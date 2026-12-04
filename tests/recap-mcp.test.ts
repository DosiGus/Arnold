/**
 * The "seen" marker of the recap (UX-006): a receipt without data changes.
 * Appears exactly once, never for an unknown or open workout, and a failing
 * read of the marker shows nothing. Synthetic fixture data only.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import { createHttpApp } from "../src/server/http";
import { createFixtureLogging } from "../src/server/workout/fixture";
import { recapFor } from "../src/server/workout/recap";
import { buildDashboardView } from "../src/server/arnold-presenter";
import { demoHistoryDataset } from "../src/server/plan/demo-history";
import { MarkRecapSeenOutputSchema } from "../src/shared/recap-contract";
import { TOOL_ACCESS } from "../src/server/auth/tool-access";

const TODAY = "2026-11-03";
const context = { generatedAt: "2026-11-03T18:00:00Z" };

describe("recap seen marker", () => {
  it("shows the recap once, then never again", async () => {
    const dataset = demoHistoryDataset(TODAY);
    const runtime = createFixtureLogging(dataset);
    const view = buildDashboardView(dataset, context, {
      reference_date: TODAY,
    });
    const first = await recapFor(dataset, view, TODAY, runtime.service);
    expect(first).not.toBeNull();
    // Same again: still unseen, nothing was written by reading.
    expect(
      await recapFor(dataset, view, TODAY, runtime.service),
    ).not.toBeNull();
    const marked = await runtime.service.markRecapSeen(
      { workout_id: first!.workout_id },
      undefined,
    );
    expect(marked).toMatchObject({ ok: true, replayed: false });
    expect(await recapFor(dataset, view, TODAY, runtime.service)).toBeNull();
    // Twice is the same: replayed, no second write.
    expect(
      await runtime.service.markRecapSeen({ workout_id: first!.workout_id }),
    ).toMatchObject({ ok: true, replayed: true });
    // Training data stays exactly as it was.
    expect(await runtime.store.read()).toEqual(dataset);
    // A newer workout would show a recap again; this one stays seen.
    expect(runtime.store.operations.size).toBe(1);
  });

  it("refuses an unknown or unfinished workout and stores nothing", async () => {
    const dataset = demoHistoryDataset(TODAY);
    const runtime = createFixtureLogging(dataset);
    const unknown = await runtime.service.markRecapSeen({ workout_id: "nope" });
    expect(unknown).toMatchObject({
      ok: false,
      error: { code: "WORKOUT_NOT_FOUND" },
    });
    const bad = await runtime.service.markRecapSeen({ extra: 1 });
    expect(bad.ok).toBe(false);
    expect(runtime.store.operations.size).toBe(0);
  });

  it("shows nothing when the marker cannot be read", async () => {
    const dataset = demoHistoryDataset(TODAY);
    const view = buildDashboardView(dataset, context, {
      reference_date: TODAY,
    });
    const broken = {
      isRecapSeen: async () => {
        throw new Error("down");
      },
    };
    expect(await recapFor(dataset, view, TODAY, broken)).toBeNull();
    // Without a write service there is no marker, so no recap either.
    expect(await recapFor(dataset, view, TODAY, undefined)).toBeNull();
  });
});

let client: Client, http: Server;
const call = async (name: string, args: Record<string, unknown> = {}) =>
  (await client.callTool({ name, arguments: args })) as CallToolResult;

beforeEach(async () => {
  http = createHttpApp({ workoutRuntime: createFixtureLogging() }).listen(
    0,
    "127.0.0.1",
  );
  await new Promise<void>((resolve, reject) => {
    http.once("listening", resolve);
    http.once("error", reject);
  });
  client = new Client({ name: "synthetic-recap-tests", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
});
afterEach(async () => {
  await client?.close();
  await new Promise<void>((resolve) => {
    http?.close(() => resolve());
    http?.closeAllConnections();
  });
});

describe("mark_recap_seen tool", () => {
  it("is registered and classified as a write", async () => {
    const { tools } = await client.listTools();
    expect(tools.some((t) => t.name === "mark_recap_seen")).toBe(true);
    expect(TOOL_ACCESS.mark_recap_seen).toBe("AUTHENTICATED_WRITE");
  });

  it("takes only a workout id and rejects a foreign one", async () => {
    const result = await call("mark_recap_seen", { workout_id: "not-mine" });
    const out = MarkRecapSeenOutputSchema.parse(result.structuredContent);
    expect(out).toMatchObject({
      ok: false,
      error: { code: "WORKOUT_NOT_FOUND" },
    });
    // A user id or request id in the arguments is refused, not honoured.
    const sneaky = await call("mark_recap_seen", {
      workout_id: "x",
      user_id: "usr_other",
    });
    expect(sneaky.isError).toBe(true);
  });
});

/* ------------------------------------------------------------ W6-03 */

import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";
import { restHintFor } from "../src/server/workout/rest-review";
import { weekLoadFor, withReview } from "../src/server/workout/recap";

const SQUAT = "ex_squat";

/**
 * A hand-made strength history (synthetic): one exercise `SQUAT` with a plan
 * rest of 100 s, trainings on the given days, and the sets' rests either in
 * the set columns (`columns`) or only in a watch recording (`watch`).
 */
function history(
  days: string[],
  rest_s: number,
  mode: "columns" | "watch",
  extra: Record<string, unknown> = {},
) {
  const workouts: unknown[] = [];
  const sets: unknown[] = [];
  const recordings = new Map<string, unknown>();
  days.forEach((day, n) => {
    const id = `wk_${n}`;
    const started = Date.parse(`${day}T10:00:00Z`);
    workouts.push({
      workout_id: id,
      workout_date_local: day,
      status: "completed",
      activity_type: "strength",
      created_at_utc: `${day}T10:00:00Z`,
      started_at_utc: `${day}T10:00:00Z`,
      ended_at_utc: `${day}T11:00:00Z`,
      client_session_id: mode === "watch" ? `cs_${n}` : null,
      session_rpe: 7,
    });
    const timings: unknown[] = [];
    let clock = 0;
    for (let i = 1; i <= 3; i += 1) {
      clock += i === 1 ? 0 : rest_s;
      const base = {
        set_id: `${id}_s${i}`,
        workout_id: id,
        exercise_id: SQUAT,
        plan_item_id: "pi_squat",
        exercise_name_snapshot: "Kniebeuge",
        exercise_order: 1,
        set_number: i,
        set_type: "working",
        side: "both",
        status: "active",
        rir: 2,
      };
      sets.push(
        mode === "columns"
          ? {
              ...base,
              started_at_utc: new Date(started + clock * 1000).toISOString(),
              ended_at_utc: new Date(
                started + (clock + 30) * 1000,
              ).toISOString(),
            }
          : base,
      );
      timings.push({
        exercise_order: 1,
        set_number: i,
        side: "both",
        rest_before_s: i === 1 ? 120 : rest_s,
      });
      clock += 30;
    }
    if (mode === "watch")
      recordings.set(`cs_${n}`, {
        client_session_id: `cs_${n}`,
        started_at_utc: `${day}T10:00:00Z`,
        ended_at_utc: `${day}T11:00:00Z`,
        set_timings: timings,
        health: null,
      });
  });
  const dataset = {
    workouts,
    sets,
    planItems: [
      {
        plan_item_id: "pi_squat",
        rest_seconds: 100,
        exercise_role: "main",
      },
    ],
    exercises: [{ exercise_id: SQUAT, mechanic: "compound" }],
    plans: [
      {
        plan_version_id: "pv",
        status: "active",
        week_scaffold: {
          kind: "planned",
          reference_load_au: 300,
          profile: { short_rests_by_choice: null },
        },
      },
    ],
    ...extra,
  } as unknown as ArnoldDataset;
  const source = {
    async watchRecordings(ids: readonly string[]) {
      return ids.flatMap((id) =>
        recordings.has(id) ? [recordings.get(id) as never] : [],
      );
    },
  };
  return { dataset, source };
}

const DAYS = ["2026-10-20", "2026-10-22", "2026-10-26"];

describe("rest hint (W6-03, F110, 4.10 Nr. 7 and 11)", () => {
  it("reads the set columns first", async () => {
    const { dataset, source } = history(DAYS, 50, "columns");
    const hint = await restHintFor(dataset, source, "2026-10-27");
    expect(hint).toMatchObject({ exercise_id: SQUAT, kind: "short_rests" });
    expect(hint?.message_de).toContain("Kniebeuge");
  });

  it("a watch training from before 017 (times only in set_timings) is evaluated", async () => {
    const { dataset, source } = history(DAYS, 50, "watch");
    expect(
      (dataset.sets as readonly { started_at_utc?: string }[]).some(
        (s) => s.started_at_utc !== undefined,
      ),
    ).toBe(false);
    expect(await restHintFor(dataset, source, "2026-10-27")).toMatchObject({
      exercise_id: SQUAT,
      kind: "short_rests",
    });
    const long = history(DAYS, 200, "watch");
    expect(
      await restHintFor(long.dataset, long.source, "2026-10-27"),
    ).toMatchObject({ kind: "long_rests" });
  });

  it("no hint without times, near the plan, or when the source cannot answer", async () => {
    const none = history(DAYS, 50, "watch");
    expect(
      await restHintFor(none.dataset, undefined, "2026-10-27"),
    ).toBeUndefined();
    const failing = {
      async watchRecordings(): Promise<never> {
        throw new Error("down");
      },
    };
    expect(
      await restHintFor(none.dataset, failing, "2026-10-27"),
    ).toBeUndefined();
    const near = history(DAYS, 100, "columns");
    expect(
      await restHintFor(near.dataset, near.source, "2026-10-27"),
    ).toBeUndefined();
  });

  it("is not given for a training older than two weeks", async () => {
    const { dataset, source } = history(DAYS, 50, "columns");
    expect(await restHintFor(dataset, source, "2026-11-20")).toBeUndefined();
  });

  it("waits 28 days after a hint, then comes back (cooldown, recomputed)", async () => {
    // A fourth session keeps the pattern, but the finding already stood on
    // the 26th: no second hint inside 28 days.
    const four = history([...DAYS, "2026-10-28"], 50, "columns");
    expect(
      await restHintFor(four.dataset, four.source, "2026-10-29"),
    ).toBeUndefined();
    // Old sessions in the history do not matter; the pattern had a finding on
    // 2 Dec within 28 days of 4 Dec, so still no second hint.
    const later = history(
      [...DAYS, "2026-11-30", "2026-12-02", "2026-12-04"],
      50,
      "columns",
    );
    expect(
      await restHintFor(later.dataset, later.source, "2026-12-04"),
    ).toBeUndefined();
    // Without a finding in the 28 days before, it is due.
    const fresh = history(
      ["2026-11-30", "2026-12-02", "2026-12-04"],
      50,
      "columns",
    );
    expect(
      await restHintFor(fresh.dataset, fresh.source, "2026-12-04"),
    ).toMatchObject({ kind: "short_rests" });
  });
});

describe("week load and review on the overview (W6-03)", () => {
  // 2026-10-26 is a Monday.
  it("rates the calendar week against the scaffold reference", () => {
    const { dataset } = history(["2026-10-26", "2026-10-28"], 100, "columns");
    const load = weekLoadFor(dataset, "2026-10-29");
    // Two trainings, session RPE 7, set times: 90 s work + 0.5 x 200 s rest.
    expect(load?.week_start_local).toBe("2026-10-26");
    expect(load?.sessions).toHaveLength(2);
    expect(load?.sessions[0]).toMatchObject({
      minutes_source: "set_times",
      rpe_source: "session_rpe",
    });
    expect(load?.reference_load_au).toBe(300);
    expect(load?.finding).toBeNull();
  });

  it("is above the reference with a big week, and absent without a reference", () => {
    const { dataset } = history(["2026-10-26"], 100, "columns", {
      runScoreInputs: [
        {
          workout_id: "r1",
          date: "2026-10-27",
          run_type: "tempo",
          distance_m: 10000,
          duration_s: 3600,
          hr_avg_bpm: null,
        },
      ],
    });
    expect(weekLoadFor(dataset, "2026-10-29")?.finding).toBe(
      "week_load_above_reference",
    );
    const bare = {
      ...dataset,
      plans: [{ plan_version_id: "pv", status: "active" }],
    } as unknown as ArnoldDataset;
    expect(weekLoadFor(bare, "2026-10-29")).toBeUndefined();
  });

  it("route v1 leaves the view unchanged, route v2 adds the fields", async () => {
    const { dataset, source } = history(DAYS, 50, "columns", {
      runScoreInputs: [
        {
          workout_id: "r1",
          date: "2026-10-27",
          run_type: "tempo",
          distance_m: 10000,
          duration_s: 3600,
          hr_avg_bpm: null,
        },
      ],
    });
    const view = {
      state: "ready",
      recap: null,
    } as unknown as ArnoldDashboardView;
    const v1 = await withReview(dataset, view, "2026-10-27", source, "v1");
    expect(v1).toBe(view);
    const v2 = await withReview(dataset, view, "2026-10-27", source, "v2");
    expect(v2.rest_hint).toMatchObject({ kind: "short_rests" });
    expect(v2.week_load?.week_start_local).toBe("2026-10-26");
    expect(v2.recap).toBeNull();
  });

  it("puts both into the recap, the rest hint only for strength", async () => {
    const { dataset, source } = history(DAYS, 50, "columns");
    const strength = {
      state: "ready",
      recap: { kind: "strength", workout_id: "wk_2" },
    } as unknown as ArnoldDashboardView;
    const done = await withReview(
      dataset,
      strength,
      "2026-10-27",
      source,
      "v2",
    );
    expect(done.recap?.rest_hint).toMatchObject({ kind: "short_rests" });
    expect(done.recap?.week_load).toBeDefined();
    const run = {
      state: "ready",
      recap: { kind: "run", workout_id: "r" },
    } as unknown as ArnoldDashboardView;
    const ran = await withReview(dataset, run, "2026-10-27", source, "v2");
    expect(ran.recap?.rest_hint).toBeUndefined();
    expect(ran.recap?.week_load).toBeDefined();
  });

  it("stays quiet when the dashboard is not ready", async () => {
    const { dataset, source } = history(DAYS, 50, "columns");
    const view = { state: "empty_history" } as unknown as ArnoldDashboardView;
    expect(await withReview(dataset, view, "2026-10-27", source, "v2")).toBe(
      view,
    );
  });
});
