/**
 * B13: the server side of the chat test corpus (docs/beta/ABNAHME.md, C8).
 *
 * Whether ChatGPT asks back is checked by hand with the corpus. What can be
 * enforced is enforced here: no workout in the future (W3), no 1000 kg
 * without an explicit yes (W2), "yesterday" is the local calendar day (M5),
 * and the descriptions carry the rules the corpus expects.
 */
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import type { Server } from "node:http";
import {
  FixtureAuthorizationGuard,
  InMemoryArnoldStore,
} from "../src/server/workout/infrastructure";
import { WorkoutLoggingService } from "../src/server/workout/service";
import {
  createFixturePlanning,
  planFixtureDataset,
} from "../src/server/plan/fixture";
import { createHttpApp } from "../src/server/http";
import { ARNOLD_INSTRUCTIONS } from "../src/server/mcp-arnold";
import { proposeExercise } from "../src/server/workout/proposal";
import { UNUSUAL_SET_LIMITS } from "../src/shared/workout-contract";

// 00:30 in Berlin on 1 November, still 31 October in UTC.
const NOW = "2026-10-31T23:30:00Z";

function service() {
  const dataset = planFixtureDataset();
  const memory = new InMemoryArnoldStore(dataset);
  return {
    memory,
    logging: new WorkoutLoggingService({
      mode: "fixture",
      trackerId: dataset.config.tracker_id,
      store: memory,
      authorization: new FixtureAuthorizationGuard(dataset.config.tracker_id),
      clock: () => new Date(NOW),
    }),
  };
}
const start = (date: string, request_id = `start-${date}`) => ({
  request_id,
  workout_date_local: date,
  timezone: "Europe/Berlin",
  session_name: "Korpus",
});
const set = (load_kg: number, reps = 5) => ({
  exercise_id: "plan-fx-bench",
  set_type: "working",
  reps,
  reps_basis: "total",
  load_kg,
  load_basis: "total",
  implement_count: 1,
  execution_mode: "bilateral_simultaneous",
  side: "both",
});

describe("W3 and M5: calendar dates", () => {
  it("refuses a workout tomorrow and stores nothing", async () => {
    const { memory, logging } = service();
    const before = await memory.read();
    const refused = await logging.startWorkout(start("2026-11-02"));
    expect(refused.error).toMatchObject({
      code: "DATE_IN_FUTURE",
      recovery: "none",
    });
    expect(refused.error!.message).toContain("2026-11-01");
    expect(await memory.read()).toEqual(before);
  });

  it("uses the user's local day, also shortly after midnight", async () => {
    const { logging } = service();
    // Already 1 November in Berlin, although UTC still says 31 October.
    expect((await logging.startWorkout(start("2026-11-01"))).ok).toBe(true);
    // "Gestern" is 31 October.
    const yesterday = await logging.startWorkout(start("2026-10-31"));
    expect(yesterday.ok).toBe(true);
    expect(yesterday.result!.workout!.workout_date_local).toBe("2026-10-31");
  });
});

describe("W2: unusual values need an explicit yes", () => {
  it("refuses 1000 kg without confirmation, then stores it once confirmed", async () => {
    const { memory, logging } = service();
    const workout = (await logging.startWorkout(start("2026-11-01"))).result!
      .workout!;
    const input = {
      request_id: "squat-1000",
      workout_id: workout.workout_id,
      sets: [set(1000)],
    };
    const refused = await logging.logWorkoutSets(input);
    expect(refused.error).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      recovery: "none",
      retryable: false,
    });
    expect(refused.error!.message).toContain("confirm_unusual_values");
    expect(
      (await memory.read()).sets.filter((s) => s.load_kg === 1000),
    ).toHaveLength(0);

    const confirmed = await logging.logWorkoutSets({
      ...input,
      confirm_unusual_values: true,
    });
    expect(confirmed.ok, confirmed.error?.message).toBe(true);
  });

  it("logs ordinary values directly and guards corrections too", async () => {
    const { logging } = service();
    const workout = (await logging.startWorkout(start("2026-11-01"))).result!
      .workout!;
    const logged = await logging.logWorkoutSets({
      request_id: "bench-100",
      workout_id: workout.workout_id,
      sets: [set(100, 8)],
    });
    expect(logged.ok).toBe(true);
    const stored = logged.result!.sets[0];
    const tooMany = await logging.updateSet({
      request_id: "fix-reps",
      set_id: stored.set_id,
      expected_row_revision: stored.row_revision,
      changes: { reps: UNUSUAL_SET_LIMITS.reps + 1 },
    });
    expect(tooMany.error?.code).toBe("CONFIRMATION_REQUIRED");
    const fixed = await logging.updateSet({
      request_id: "fix-reps-ok",
      set_id: stored.set_id,
      expected_row_revision: stored.row_revision,
      changes: { reps: 10 },
    });
    expect(fixed.ok).toBe(true);
  });
});

describe("0 kg on a barbell, dumbbell or machine is a missing weight", () => {
  it("asks before storing it, for logging, correcting and whole trainings", async () => {
    const { memory, logging } = service();
    const workout = (await logging.startWorkout(start("2026-11-01"))).result!
      .workout!;
    const input = {
      request_id: "bench-0",
      workout_id: workout.workout_id,
      sets: [set(0, 8)],
    };
    const refused = await logging.logWorkoutSets(input);
    expect(refused.error).toMatchObject({
      code: "CONFIRMATION_REQUIRED",
      retryable: false,
    });
    expect(refused.error!.message).toContain("nach dem Gewicht fragen");
    expect((await memory.read()).sets.some((s) => s.load_kg === 0)).toBe(false);

    const stored = (
      await logging.logWorkoutSets({
        ...input,
        request_id: "bench-60",
        sets: [set(60, 8)],
      })
    ).result!.sets[0];
    const toZero = await logging.updateSet({
      request_id: "fix-0",
      set_id: stored.set_id,
      expected_row_revision: stored.row_revision,
      changes: { load_kg: 0 },
    });
    expect(toZero.error?.code).toBe("CONFIRMATION_REQUIRED");

    const whole = await logging.execute("log_workout", {
      request_id: "whole-0",
      workout_date_local: "2026-11-01",
      timezone: "Europe/Berlin",
      session_name: "Drücken",
      exercises: [
        { exercise_id: stored.exercise_id, set_count: 3, reps: 8, load_kg: 0 },
      ],
    });
    expect(whole.error?.code).toBe("CONFIRMATION_REQUIRED");
  });

  it("stores it after a yes, and never proposes 0 kg from it", async () => {
    const { memory, logging } = service();
    const log = (id: string, date: string, load_kg: number) =>
      logging.execute("log_workout", {
        request_id: id,
        workout_date_local: date,
        timezone: "Europe/Berlin",
        session_name: "Drücken",
        exercises: [
          { exercise_id: set(1).exercise_id, set_count: 3, reps: 8, load_kg },
        ],
        ...(load_kg === 0 ? { confirm_unusual_values: true } : {}),
      });
    const zero = await log("z-1", "2026-10-31", 0);
    expect(zero.ok, zero.error?.message).toBe(true);
    const propose = async () => {
      const all = await memory.read();
      const own = new Set(["2026-10-30", "2026-10-31"]);
      const data = {
        ...all,
        // Only what this test logged, not the fixture's own history.
        workouts: all.workouts.filter(
          (w) =>
            own.has(w.workout_date_local) &&
            w.session_name_snapshot === "Drücken",
        ),
      };
      return proposeExercise(
        data,
        data.exercises.find((e) => e.exercise_id === set(1).exercise_id)!,
        undefined,
      );
    };
    const unknown = await propose();
    expect(unknown.missing).toContain("load");
    expect(unknown.sets.some((s) => s.load_kg === 0)).toBe(false);
    // An older real weight stands, a later 0 does not replace it.
    expect((await log("z-2", "2026-10-30", 60)).ok).toBe(true);
    expect((await propose()).sets.map((s) => s.load_kg)).toEqual([60, 60, 60]);
  });
});

describe("descriptions follow the corpus", () => {
  let http: Server;
  let client: Client;
  beforeAll(async () => {
    http = createHttpApp({ env: {} }).listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => http.once("listening", resolve));
    client = new Client({ name: "corpus", version: "1" });
    await client.connect(
      new StreamableHTTPClientTransport(
        new URL(
          `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
        ),
      ),
    );
  });
  afterAll(async () => {
    await client?.close();
    await new Promise<void>((resolve) => {
      http?.close(() => resolve());
      http?.closeAllConnections();
    });
  });
  const description = async (name: string) =>
    (await client.listTools()).tools.find((tool) => tool.name === name)!
      .description!;

  it("sends a bare call to the start view, and from there to an open setup", async () => {
    const show = await description("show_arnold_dashboard");
    const first = show.slice(0, 450);
    expect(first).toContain("ganz ohne weiteren Text");
    expect(first).toContain("nie mit einer Auswahl im Text antworten");
    expect(first).toContain("noch nicht eingerichtet");
    expect(first).toContain("show_arnold_onboarding");
    expect(ARNOLD_INSTRUCTIONS).toContain("nie eine Auswahl im Text");
  });

  it("tells ChatGPT to ask instead of guessing", async () => {
    for (const phrase of [
      "Nachfragen statt raten",
      "Keine Sätze, Gewichte oder Übungen erfinden",
      "„gestern“ ist der gestrige lokale Tag",
      "RPE 8 entspricht etwa RIR 1–2",
      "zwei Einheiten an einem Tag zählen als ein Tag",
    ])
      expect(ARNOLD_INSTRUCTIONS).toContain(phrase);
  });

  it("puts the rules at the tools they belong to", async () => {
    expect(await description("log_workout_sets")).toContain(
      "zuerst nachfragen",
    );
    expect(await description("log_workout_sets")).toContain(
      "confirm_unusual_values",
    );
    expect(await description("update_set")).toContain(
      "nicht verwerfen und neu anlegen",
    );
    expect(await description("start_workout")).toContain(
      "ein Datum in der Zukunft wird abgelehnt",
    );
    expect(await description("void_set")).toContain("welcher gemeint ist");
    expect(await description("activate_training_plan")).toContain(
      "welcher aktiviert werden soll",
    );
    expect(await description("show_arnold_dashboard")).toContain(
      "start_workout erst",
    );
  });
});

describe("UX-003: the start view and the buttons", () => {
  it("opens the start view for a bare '@Arnold' and names the four buttons", () => {
    expect(ARNOLD_INSTRUCTIONS).toContain("„@Arnold“");
    expect(ARNOLD_INSTRUCTIONS).toContain("immer die Startansicht zeigen");
    for (const sentence of [
      "Zeig mir mein nächstes Training.",
      "Ich möchte meinen Plan ändern.",
      "Ich habe eine Ausnahme, zum Beispiel Urlaub.",
      "Ich möchte ein Ziel anpassen.",
    ])
      expect(ARNOLD_INSTRUCTIONS).toContain(`„${sentence}“`);
  });
});

describe("UX-013: the plan change ends in the card", () => {
  it("shows plan_change after the comparison, in the server text and in both skill flows", () => {
    const skill = readFileSync(
      "plugins/arnold/skills/arnold-trainingsplan/SKILL.md",
      "utf8",
    );
    expect(ARNOLD_INSTRUCTIONS).toContain("Karte plan_change");
    const after = skill
      .split("\n")
      .filter((line) => line.includes("compare_plan_versions"));
    expect(after.length).toBeGreaterThanOrEqual(2);
    for (const line of after) {
      expect(line).toContain("plan_change");
      expect(line).toContain("activate_training_plan");
    }
  });
});

/**
 * UX-008: one corpus case per example sentence of an adjustment for a while.
 * Whether ChatGPT picks the call is checked by hand; enforced here: the
 * instructions name sentence, tool and kind, the call the sentence maps to
 * yields the right days, and it is only a draft until the user's yes.
 */
describe("UX-008: adjustment for a while", () => {
  // Tuesday, 17 November 2026, 10:00 in Berlin.
  const AT = "2026-11-17T09:00:00Z";
  const CASES = [
    {
      sentence: "Ich habe heute nur 20 Minuten.",
      input: { kind: "today", minutes_per_session: 20 },
      days: ["2026-11-17", "2026-11-17"],
    },
    {
      sentence: "Ich habe diese Woche wenig Zeit.",
      input: { kind: "week", sessions_per_week: 2 },
      days: ["2026-11-17", "2026-11-22"],
    },
    {
      sentence: "Ich habe diesen Monat keine Zeit.",
      input: { kind: "month" },
      days: ["2026-11-17", "2026-11-30"],
    },
  ] as const;

  it.each(CASES)(
    '"$sentence" → create_plan_adjustment, a draft for the right days',
    async ({ sentence, input, days }) => {
      expect(ARNOLD_INSTRUCTIONS).toContain(`„${sentence}“`);
      const at = ARNOLD_INSTRUCTIONS.indexOf(`„${sentence}“`);
      expect(ARNOLD_INSTRUCTIONS.slice(at, at + 120)).toContain(
        `kind ${input.kind}`,
      );
      const runtime = createFixturePlanning(planFixtureDataset(), {
        clock: () => new Date(AT),
      });
      const created = await runtime.plans.adjustments.execute(
        "create_plan_adjustment",
        { request_id: "corpus", timezone: "Europe/Berlin", ...input },
      );
      expect(created.error).toBeNull();
      const adjustment = created.result!.plan_adjustment.adjustment;
      expect([adjustment.start_date_local, adjustment.end_date_local]).toEqual(
        days,
      );
      // Not in force before the click or an explicit yes.
      expect(adjustment.status).toBe("draft");
      expect(created.result!.plan_adjustment.running).toBe(false);
    },
  );

  it("confirms only after a yes and never invents numbers", () => {
    expect(ARNOLD_INSTRUCTIONS).toContain(
      "Wirksam erst per Knopf in der Karte oder nach einem ausdrücklichen Ja über confirm_plan_adjustment, nie von selbst",
    );
    expect(ARNOLD_INSTRUCTIONS).toContain(
      "stecken Zeitraum und Umfang schon im Satz, entfällt die Rückfrage",
    );
  });
});
