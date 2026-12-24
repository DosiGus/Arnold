/**
 * "You missed several units" over five weeks and more, asked on every day
 * through the real server: it must never be said to someone who did
 * everything, and it must be said after a week that was really left out.
 * Invented accounts, moved clock.
 */
import type { Server } from "node:http";
import { randomUUID as rid } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
  type CallToolResult,
} from "@modelcontextprotocol/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays } from "../src/analytics/period";
import { newTrackerDataset } from "../src/server/account/catalog";
import { createHttpApp } from "../src/server/http";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

const TZ = "Europe/Berlin";
/** Monday. */
const MONDAY = "2027-01-04";
const MISSED = "mehrere Einheiten verpasst";

let close: () => Promise<void> = async () => undefined;
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"] }));
afterEach(async () => {
  await close();
  vi.useRealTimers();
});
const at = (date: string, time = "18:00:00") =>
  vi.setSystemTime(new Date(`${date}T${time}Z`));

type Json = Record<string, any>;

async function setUp(start: string, running: boolean) {
  at(start, "07:00:00");
  const http: Server = createHttpApp({
    allowedHosts: ["127.0.0.1"],
    workoutRuntime: createFixtureOnboarding({
      dataset: newTrackerDataset("trk_weeks"),
    }),
  }).listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "weeks", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
  close = async () => {
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
  const call = async (name: string, args: Json = {}): Promise<Json> => {
    const r = (await client.callTool({
      name,
      arguments: args,
    })) as CallToolResult;
    expect(r.isError, `${name}: ${JSON.stringify(r.content)}`).toBeFalsy();
    return r.structuredContent as Json;
  };
  await call("show_arnold_onboarding");
  await call("update_onboarding_profile", {
    request_id: rid(),
    profile: {
      path: "arnold_plan",
      person: {
        sex: "female",
        age_years: 34,
        height_cm: 170,
        body_weight_kg: 68,
        health_notice: {
          acknowledge: true,
          text_version: HEALTH_NOTICE_TEXT_VERSION,
          adult_confirmed: true,
        },
      },
      training: {
        modules: {
          strength: true,
          running,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "general_fitness",
        session_minutes: 45,
        places: ["gym"],
        strength_background: { recent: "regular", years: "1to3" },
        ...(running
          ? {
              days_per_week: 4,
              strength_days_per_week: 2,
              run: {
                aims: ["fitness"],
                runs_per_week: 2,
                background: { recent: "gt10", years: "1to3" },
              },
            }
          : { days_per_week: 3, training_days: ["mon", "wed", "fri"] }),
      },
    },
  });
  await call("build_onboarding_plan", { request_id: rid() });
  const built = JSON.stringify(await call("get_onboarding_plan"));
  await call("confirm_onboarding_plan", {
    request_id: rid(),
    confirmation: {
      plan_version_id: built.match(/"plan_version_id":"([^"]+)"/)![1],
      row_revision: Number(built.match(/"row_revision":(\d+)/)![1]),
      confirmed: true,
    },
  });
  await call("finish_arnold_setup", { request_id: rid() });

  /** Trains everything the plan has on this day. */
  const train = async (date: string) => {
    const { days } = await call("get_run_week", { timezone: TZ, date });
    const day = (days as Json[]).find((d) => d.date === date)!;
    const units = [...(day.planned ?? [])] as Json[];
    for (const run of (day.runs as Json[]).filter(
      (r) => r.status === "planned",
    ))
      await call("log_run", {
        request_id: rid(),
        timezone: TZ,
        workout_date_local: date,
        planned_workout_id: run.workout_id,
        timer_s: 1800,
        distance_m: 5000,
      });
    for (const unit of units)
      await (unit.kind === "strength"
        ? call("log_workout", {
            request_id: rid(),
            timezone: TZ,
            workout_date_local: date,
            session_id: unit.session_id,
          })
        : call("log_run", {
            request_id: rid(),
            timezone: TZ,
            workout_date_local: date,
            environment: "outdoor",
            timer_s: 1800,
            distance_m: 5000,
          }));
    return units.length + day.runs.length;
  };
  /** The day's overview; whether it says that units were missed. */
  const hinted = async () =>
    JSON.stringify(
      (await call("get_arnold_dashboard", { timezone: TZ })).review_offers ??
        [],
    ).includes(MISSED);
  /** Another exercise target in a new version, taken over at once. */
  const changePlan = async () => {
    const version = async (name: string, args: Json) =>
      (await call(name, { request_id: rid(), ...args })).result.plan.version;
    const { plan } = await call("get_training_plan");
    const draft = await version("create_plan_version", {
      source_plan_version_id: plan.plan_version_id,
    });
    const item = draft.sessions[0].exercises[0];
    const edited = await version("update_plan_draft", {
      plan_version_id: draft.plan_version_id,
      expected_row_revision: draft.row_revision,
      edits: [
        {
          type: "update_plan_exercise_targets",
          plan_item_id: item.plan_item_id,
          targets: { rest_seconds: item.rest_seconds + 15 },
        },
      ],
    });
    const done = await call("activate_training_plan", {
      request_id: rid(),
      plan_version_id: edited.plan_version_id,
      expected_row_revision: edited.row_revision,
      confirmation: {
        plan_version_id: edited.plan_version_id,
        row_revision: edited.row_revision,
        confirmed: true,
      },
    });
    expect(done.result.activation.adjustments).toMatchObject([
      { outcome: "carried" },
    ]);
  };
  return { call, train, hinted, changePlan };
}

/** Every day of `weeks` weeks: train (or not), then ask. Days with the hint. */
async function live(
  user: Awaited<ReturnType<typeof setUp>>,
  start: string,
  days: number,
  trains: (date: string) => boolean = () => true,
  morning: (date: string) => Promise<unknown> = async () => undefined,
) {
  const hints: string[] = [];
  let units = 0;
  for (let i = 0; i < days; i += 1) {
    const date = addDays(start, i);
    at(date, "06:00:00");
    await morning(date);
    if (await user.hinted()) hints.push(`${date} früh`);
    at(date);
    if (trains(date)) units += await user.train(date);
    if (await user.hinted()) hints.push(date);
  }
  return { hints, units };
}

describe("missed units, asked every day", () => {
  it("strength three times a week, all done: never", async () => {
    const user = await setUp(MONDAY, false);
    const { hints, units } = await live(user, MONDAY, 42);
    expect(units).toBe(18);
    expect(hints).toEqual([]);
  }, 60_000);

  it("strength and running, all done: never", async () => {
    const user = await setUp(MONDAY, true);
    const { hints, units } = await live(user, MONDAY, 35);
    expect(units).toBeGreaterThanOrEqual(18);
    expect(hints).toEqual([]);
  }, 60_000);

  it("the same with the runs of every week entered on Monday", async () => {
    const user = await setUp(MONDAY, true);
    const { hints } = await live(
      user,
      MONDAY,
      35,
      () => true,
      async (date) => {
        if (new Date(`${date}T00:00:00Z`).getUTCDay() !== 1) return;
        const preview = await user.call("schedule_run_week", { timezone: TZ });
        await user.call("schedule_run_week", {
          timezone: TZ,
          confirm: true,
          request_id: rid(),
          preview_hash: preview.result.preview_hash,
        });
      },
    );
    expect(hints).toEqual([]);
  }, 60_000);

  it.each([false, true])(
    "set up on a Thursday (running: %s), all done from then on: never",
    async (running) => {
      const start = addDays(MONDAY, 3);
      const user = await setUp(start, running);
      const { hints } = await live(user, start, 37);
      expect(hints).toEqual([]);
    },
    60_000,
  );

  it.each([false, true])(
    "a week really left out (running: %s): said from the Monday after, then gone",
    async (running) => {
      const user = await setUp(MONDAY, running);
      const [from, to] = [addDays(MONDAY, 14), addDays(MONDAY, 20)];
      const { hints } = await live(
        user,
        MONDAY,
        42,
        (date) => date < from || date > to,
      );
      expect(hints[0]).toBe(`${addDays(to, 1)} früh`);
      // Two weeks after the left out week nothing of it is said any more.
      expect(hints.at(-1)! < addDays(to, 14)).toBe(true);
    },
    60_000,
  );

  it.each([false, true])(
    "a holiday week agreed on with one session (plan changed in it: %s): never, and the streak holds",
    async (changed) => {
      const user = await setUp(MONDAY, false);
      const [from, to] = [addDays(MONDAY, 14), addDays(MONDAY, 20)];
      const streak: number[] = [];
      const next: unknown[] = [];
      const { hints } = await live(
        user,
        MONDAY,
        42,
        // Only the first session of the holiday week.
        (date) => date <= from || date > to,
        async (date) => {
          if (date === addDays(from, -1)) {
            const made = (
              await user.call("create_plan_adjustment", {
                request_id: rid(),
                timezone: TZ,
                kind: "range",
                start_date_local: from,
                end_date_local: to,
                sessions_per_week: 1,
              })
            ).result.plan_adjustment.adjustment;
            await user.call("confirm_plan_adjustment", {
              request_id: rid(),
              plan_adjustment_id: made.plan_adjustment_id,
              expected_row_revision: made.row_revision,
            });
          }
          // Wednesday: the adjustment is called off and made again.
          if (changed && date === addDays(from, 2)) await user.changePlan();
          const view = await user.call("get_arnold_dashboard", {
            timezone: TZ,
          });
          streak.push(view.home.streak.current);
          if (date > from && date <= to)
            next.push(view.home.next_session?.date);
        },
      );
      // It only ever grows: 0 to 5 full weeks, and the current one once done.
      expect(streak).toEqual([...streak].sort((a, b) => a - b));
      expect(streak.at(-1)).toBe(6);
      expect(hints).toEqual([]);
      expect(next.every((d) => typeof d === "string")).toBe(true);
      // Nothing of the holiday week is offered to be caught up.
      expect(next.filter((d) => typeof d === "string" && d <= to)).toEqual([]);
    },
    60_000,
  );
});
