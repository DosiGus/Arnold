/**
 * The run card says what the run is and only offers what gets stored: the
 * steps of a prescription in words, the lengths "Kürzer" can really save, and
 * the true length in the answer of `update_planned_run`. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  buildRunPrescription,
  referenceTempoZones,
  RUN_EXPERIENCES,
  runSteps,
  shorterRunLengths,
} from "../src/analytics/running/index";
import {
  RUN_TYPES,
  RunAnalysisResponseSchema,
  RunWeekResponseSchema,
  RunWriteResponseSchema,
  type RunEnvironment,
  type RunType,
} from "../src/shared/run-contract";
import {
  planRunToday,
  runTodayModel,
  savedLength,
  shortenInput,
  shorterText,
  upcomingRun,
  weekDays,
} from "../src/views/model/run";
import { cardServer, type CardServer } from "./fixtures/views-cards";

const TZ = "Europe/Berlin";
const paces = referenceTempoZones(
  { distance_m: 5000, time_s: 1500, date: "2026-03-01", source: "race" },
  "2026-03-05",
).value;
const plan = (
  run_type: RunType,
  extra: Partial<Parameters<typeof buildRunPrescription>[0]> = {},
) => {
  const out = buildRunPrescription({
    run_type,
    environment: "outdoor",
    experience: "intermediate",
    ...extra,
  });
  if (!out.ok) throw new Error(out.message);
  return out;
};
const steps = (...args: Parameters<typeof plan>) =>
  runSteps(plan(...args).prescription);

describe("the steps of a run", () => {
  it("say how long, how often, how hard and what comes between", () => {
    expect(steps("threshold_intervals")).toEqual([
      "12 Min. locker einlaufen",
      "4 × 8 Min. laufen (anstrengend, nur einzelne Wörter), dazwischen 90 Sek. traben",
      "10 Min. locker auslaufen",
    ]);
    expect(steps("run_walk", { experience: "beginner" })).toEqual([
      "5 Min. gehen",
      "8 × 1 Min. laufen (locker, du kannst dich unterhalten), dazwischen 90 Sek. gehen",
      "5 Min. locker auslaufen oder gehen",
    ]);
    expect(steps("base", { minutes: 45 })).toEqual([
      "45 Min. laufen (locker, du kannst dich unterhalten)",
    ]);
    expect(steps("progression", { minutes: 45 })).toHaveLength(3);
    expect(steps("test")[1]).toBe(
      "5 km laufen (so schnell, wie du es gleichmäßig schaffst)",
    );
    expect(steps("free")).toEqual(["Offen laufen (nach Gefühl)"]);
  });

  it("name a pace only when there is one", () => {
    expect(steps("tempo", { paces })[1]).toMatch(
      /Tempo \d:\d\d–\d:\d\d \/km\)$/,
    );
    expect(steps("tempo").join()).not.toContain("Tempo");
    expect(
      steps("tempo", { paces, environment: "treadmill" }).join(),
    ).not.toContain("/km");
  });

  it("exist for every kind, experience and place, short and in words", () => {
    for (const type of RUN_TYPES)
      for (const experience of RUN_EXPERIENCES)
        for (const environment of [
          "outdoor",
          "treadmill",
          "track",
        ] as RunEnvironment[]) {
          if (type === "hills" && environment === "track") continue;
          const lines = steps(type, { experience, environment, paces });
          expect(lines.length).toBeGreaterThan(0);
          for (const line of lines) {
            expect(line).not.toMatch(/undefined|null|NaN|_/);
            expect(line.length).toBeLessThan(130);
          }
        }
  });
});

describe("shorter lengths", () => {
  it("are exactly what gets stored, for every kind and experience", () => {
    // The test over a distance has no planned time: nothing to shorten.
    for (const run_type of RUN_TYPES.filter((t) => t !== "test"))
      for (const experience of RUN_EXPERIENCES) {
        const input = { run_type, experience, environment: "outdoor" } as const;
        const planned = Math.round(
          (plan(run_type, input).summary.total_s ?? 0) / 60,
        );
        if (!planned) continue;
        const { lengths } = shorterRunLengths(input, planned);
        for (const { minutes, ask } of lengths) {
          expect(minutes).toBeLessThan(planned);
          const stored = plan(run_type, { ...input, minutes: ask });
          expect(Math.round(stored.summary.total_s! / 60)).toBe(minutes);
          // An offered length is never reported as Arnold's correction.
          expect(stored.adjustments).toEqual([]);
        }
        // Nothing shorter exists than the last one offered.
        const least = plan(run_type, { ...input, minutes: 1 });
        expect(Math.round(least.summary.total_s! / 60)).toBe(
          lengths.at(-1)?.minutes ?? planned,
        );
      }
  });

  it("stop at the fartlek's limit and say why", () => {
    const input = {
      run_type: "fartlek",
      experience: "intermediate",
      environment: "outdoor",
    } as const;
    expect(shorterRunLengths(input, 36)).toEqual({
      lengths: [
        { minutes: 34, ask: 34 },
        { minutes: 32, ask: 32 },
      ],
      limit_reason: "6 bis 10 Wiederholungen für diese Laufart und Erfahrung.",
    });
    expect(shorterRunLengths(input, 32).lengths).toEqual([]);
  });

  it("come in steps of five on a steady run, down to its limit", () => {
    expect(
      shorterRunLengths(
        { run_type: "base", experience: "beginner", environment: "outdoor" },
        42,
      ).lengths.map((l) => l.minutes),
    ).toEqual([40, 35, 30, 25, 20]);
  });
});

describe("the card against the tools", () => {
  let server: CardServer;
  beforeEach(async () => {
    server = await cardServer();
  });
  afterEach(() => server.close());

  const plannedRun = (run_type: RunType, minutes: number) =>
    server.read("plan_run", RunWriteResponseSchema, {
      request_id: randomUUID(),
      timezone: TZ,
      run_type,
      minutes,
    });
  const model = async () => {
    const week = await server.read("get_run_week", RunWeekResponseSchema, {
      timezone: TZ,
    });
    const run = upcomingRun(week)!;
    const analysis = await server.read(
      "get_run_analysis",
      RunAnalysisResponseSchema,
      { view: "run", workout_id: run.workout_id, timezone: TZ },
    );
    return { week, run, m: runTodayModel(analysis, week, null, false)! };
  };
  const text = (out: { content: unknown }) =>
    (out.content as { text: string }[])[0]!.text;

  it("offers a length, stores it and names it", async () => {
    await plannedRun("fartlek", 45);
    const { m, run } = await model();
    expect(m.steps.length).toBe(3);
    expect(run.steps).toEqual(m.steps);
    expect(m.shorter!.lengths.length).toBeGreaterThan(0);
    const least = m.shorter!.lengths.at(-1)!;
    expect(shorterText(m.shorter!)).toContain(
      `Kürzer als ${least.minutes} Min.`,
    );
    const answer = await server.read(
      "update_planned_run",
      RunWriteResponseSchema,
      shortenInput(m, least.ask, randomUUID()),
    );
    expect(savedLength(answer, least.minutes)).toEqual({
      title: `Gekürzt auf ${least.minutes} Min.`,
    });
    const next = (await model()).m;
    expect(next.plannedMinutes).toBe(least.minutes);
    expect(next.shorter!.lengths).toEqual([]);
    expect(shorterText(next.shorter!)).toMatch(
      /^Kürzer geht dieser Lauf nicht/,
    );
  });

  it("tells card and model the true length when Arnold keeps to the limit", async () => {
    await plannedRun("fartlek", 45);
    const { m } = await model();
    const out = await server.raw(
      "update_planned_run",
      shortenInput(m, 10, randomUUID()),
    );
    const answer = RunWriteResponseSchema.parse(out.structuredContent);
    const real = Math.round(answer.result!.run!.planned!.total_s! / 60);
    expect(real).toBeGreaterThan(10);
    expect(text(out)).toContain(`${real} Minuten`);
    expect(text(out)).toContain(
      `Gewünscht: 10 Minuten, geplant: ${real} Minuten.`,
    );
    const saved = savedLength(answer, 10);
    expect(saved.title).toBe(`Gekürzt auf ${real} Min.`);
    expect(saved.description).toContain("Gewünscht: 10 Minuten");
  });

  it("gives steps to planned runs only", async () => {
    await server.read("log_run", RunWriteResponseSchema, {
      request_id: randomUUID(),
      timezone: TZ,
      workout_date_local: new Date().toLocaleDateString("sv", { timeZone: TZ }),
      timer_s: 1800,
      distance_m: 5000,
      environment: "outdoor",
    });
    const { run, m } = await model();
    expect(run.status).toBe("completed");
    expect(run.steps).toBeUndefined();
    expect(m).toMatchObject({ steps: [], shorter: null });
  });

  it("speaks to people in the notes of the analysis", async () => {
    const out = await server.read(
      "get_run_analysis",
      RunAnalysisResponseSchema,
      { view: "week", timezone: TZ },
    );
    expect(out.notes.join(" ")).toContain("noch nicht bekannt");
    expect(out.notes.join(" ")).not.toContain("reason");
  });
});

describe("a planned range on the week card", () => {
  const unit = (minutes_min: number, minutes_max: number) => ({
    kind: "run" as const,
    session_id: "s",
    name: "Lauf",
    status: "planned" as const,
    adjusted: false,
    run_type: "base" as const,
    minutes_min,
    minutes_max,
  });
  const detail = (lo: number, hi: number) =>
    weekDays([
      {
        date: "2026-03-02",
        weekday: 1,
        is_today: true,
        runs: [],
        strength: [],
        planned: [unit(lo, hi)],
      },
    ])[0]!.items[0]!.detail;

  it("keeps one unit on both ends", () => {
    expect(detail(40, 60)).toBe("laut Plan · 40–60 Min.");
    expect(detail(70, 90)).toBe("laut Plan · 70–90 Min.");
    expect(detail(60, 60)).toBe("laut Plan · 1 Std.");
  });

  it("shows the steps of a run of the plan that is not entered yet", () => {
    const week = {
      today: "2026-03-02",
      week_start: "2026-03-02",
      week_end: "2026-03-08",
      sessions: [],
      notes: [],
      days: [{ date: "2026-03-02", planned: [unit(30, 30)] }],
      suggestions: [
        {
          session_id: "s",
          date: "2026-03-02",
          run_type: "base",
          minutes: 30,
          minutes_reserved: false,
          steps: ["30 Min. laufen (locker)"],
        },
      ],
    } as never as Parameters<typeof planRunToday>[0];
    expect(planRunToday(week)!.steps).toEqual(["30 Min. laufen (locker)"]);
  });
});
