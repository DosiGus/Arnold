/**
 * The training card's model (src/views/model/training.ts): Arnold's proposal
 * becomes the card's rows, a ticked row becomes one set; unknown weights stay
 * unknown and bad input is named. Saving: views-training-sync.test.ts.
 */
import { describe, expect, it } from "vitest";
import {
  LogSetSchema,
  type SessionProposal,
  type WorkoutContext,
} from "../src/shared/workout-contract";
import {
  cardMessage,
  effortRow,
  issueOf,
  openTrainingOf,
  openWorkoutsOf,
  rowsOf,
  savedTwinId,
  setInput,
  storedRow,
  summaryOf,
  trainingDayOf,
} from "../src/views/model/training";

const conventions = {
  load_basis: "total",
  execution_mode: "bilateral_simultaneous",
  implement_count: 1,
  reps_basis: "total",
} as const;

const proposal: SessionProposal = {
  plan_version_id: "pv-1",
  session_id: "s-1",
  session_name: "Push",
  session_order: 1,
  exercises: [
    {
      plan_item_id: "pi-bench",
      exercise_id: "bench",
      exercise_name: "Bankdrücken",
      conventions,
      sets: [
        { reps: 8, load_kg: 62.5, side: "both" },
        { reps: 8, load_kg: 62.5, side: "both" },
      ],
      source: "progression",
      last_date: "2026-11-20",
      target_sets: 2,
      rep_min: 8,
      rep_max: 12,
      missing: [],
    },
    {
      plan_item_id: "pi-dips",
      exercise_id: "dips",
      exercise_name: "Dips",
      conventions: { ...conventions, load_basis: "bodyweight_only" },
      sets: [{ reps: 10, load_kg: null, side: "both" }],
      source: "plan",
      last_date: null,
      target_sets: 1,
      rep_min: 10,
      rep_max: 10,
      missing: [],
    },
  ],
};

describe("training card model", () => {
  it("shows Arnold's proposal set by set, an unknown weight empty", () => {
    const day = trainingDayOf(proposal);
    expect(day.exercises.map((e) => [e.name, e.sets, e.reps, e.kg])).toEqual([
      ["Bankdrücken", 2, "8–12", 62.5],
      ["Dips", 1, "10", null],
    ]);
    expect(day.exercises.map((e) => e.bodyweight)).toEqual([false, true]);
    expect(rowsOf(proposal)).toEqual({
      "pi-bench": [
        { kg: "62,5", reps: "8", done: false },
        { kg: "62,5", reps: "8", done: false },
      ],
      "pi-dips": [{ kg: "", reps: "10", done: false }],
    });
  });

  it("sends a ticked set as typed, at its place in the plan", () => {
    const sent = setInput(
      proposal.exercises[0]!,
      { kg: "62,5", reps: "9", done: true },
      2,
    );
    expect(LogSetSchema.parse(sent)).toMatchObject({
      plan_item_id: "pi-bench",
      set_number: 2,
      set_type: "working",
      reps: 9,
      load_kg: 62.5,
      side: "both",
    });
    expect(sent).not.toHaveProperty("rir");
  });

  it("shows the plan's effort target next to the goal, only when the plan has one", () => {
    const withTarget: SessionProposal = {
      ...proposal,
      exercises: [
        { ...proposal.exercises[0]!, target_rir: 2 },
        { ...proposal.exercises[1]!, target_rir: 0 },
      ],
    };
    expect(trainingDayOf(withTarget).exercises.map((e) => e.effort)).toEqual([
      "2 in Reserve",
      "bis ans Limit",
    ]);
    for (const e of trainingDayOf(proposal).exercises)
      expect(e).not.toHaveProperty("effort");
  });

  it("sends the effort answer as repetitions in reserve", () => {
    const rir = (effort: "none" | "some" | "plenty") =>
      setInput(
        proposal.exercises[0]!,
        { kg: "65", reps: "8", done: true, effort },
        1,
      )!.rir;
    expect([rir("none"), rir("some"), rir("plenty")]).toEqual([0, 1, 3]);
  });

  it("shows the warm-up sets in words and asks about the heavy first set", () => {
    const heavy: SessionProposal = {
      ...proposal,
      exercises: [
        {
          ...proposal.exercises[0]!,
          set_scheme: "top_backoff",
          warmup: [
            { reps: 5, load_kg: 30 },
            { reps: 3, load_kg: 42.5 },
          ],
        },
        proposal.exercises[1]!,
      ],
    };
    const [bench, dips] = trainingDayOf(heavy).exercises;
    expect(bench).toMatchObject({
      warmup: "30 kg × 5 · 42,5 kg × 3",
      effortAfterFirst: true,
    });
    expect(dips).not.toHaveProperty("warmup");
    expect(dips).not.toHaveProperty("effortAfterFirst");

    // The answer sits on the first row although more sets follow.
    expect([effortRow(3, true), effortRow(3, false)]).toEqual([0, 2]);
  });

  it("never sends a bodyweight set with a weight of 0", () => {
    const dips = { kg: "", reps: "10", done: true };
    expect(setInput(proposal.exercises[1]!, dips, 1)).toMatchObject({
      reps: 10,
      load_kg: null,
    });
    expect(issueOf(proposal.exercises[1]!, dips)).toBeNull();
  });

  it("sums up what was done, a bodyweight set without a weight", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0]!.done = true;
    rows["pi-dips"]![0]!.done = true;
    expect(summaryOf(proposal.exercises, rows)).toMatchObject({
      text: "2 Übungen · 2 Sätze",
      items: [{ line: "8 × 62,5 kg" }, { line: "10 Wdh." }],
    });
  });

  it("names a ticked set that cannot be stored; an open one is no problem", () => {
    const bench = proposal.exercises[0]!;
    const text = (kg: string, reps: string, done = true) =>
      issueOf(bench, { kg, reps, done })?.text ?? null;
    expect(text("60", "")).toBe(
      "Bei Bankdrücken fehlen die Wiederholungen eines erledigten Satzes.",
    );
    expect(text("", "8")).toBe(
      "Bei Bankdrücken fehlt das Gewicht eines erledigten Satzes.",
    );
    expect(text("sechzig", "8")).toContain("keine Zahl");
    expect(text("", "", false)).toBeNull();
  });
});

describe("an open training", () => {
  it("is the latest unfinished strength training", () => {
    const w = (id: string, status: string, created_at_utc: string) => ({
      workout_id: id,
      status,
      created_at_utc,
    });
    const context = {
      workouts: [
        w("old", "in_progress", "2026-11-01T10:00:00Z"),
        w("new", "in_progress", "2026-11-20T10:00:00Z"),
      ],
    } as unknown as WorkoutContext;
    expect(openWorkoutsOf(context).map((x) => x.workout_id)).toEqual([
      "new",
      "old",
    ]);
  });
});

describe("which open training counts", () => {
  const w = (workout_id: string, date: string, created: string) => ({
    workout_id,
    status: "in_progress",
    session_id: "s-1",
    workout_date_local: date,
    created_at_utc: created,
  });
  const find = (workouts: unknown[], filled: string[]) =>
    openTrainingOf(
      { workouts } as unknown as WorkoutContext,
      "s-1",
      "2026-12-20",
      async ({ workout_id }) => ({
        sets: (filled.includes(workout_id)
          ? [{ status: "active" }]
          : [{ status: "voided" }]) as WorkoutContext["sets"],
      }),
    );
  const today = w("today", "2026-12-20", "2026-12-20T10:00:00Z");
  const yesterday = w("yesterday", "2026-12-19", "2026-12-19T10:00:00Z");
  const older = w("older", "2026-12-18", "2026-12-18T10:00:00Z");

  it("asks only about one with sets, however many empty ones there are", async () => {
    expect(await find([yesterday], [])).toBeNull();
    expect(await find([yesterday, older], ["older"])).toMatchObject({
      workout: { workout_id: "older" },
      ask: true,
    });
  });

  it("uses today's again, also when it is empty", async () => {
    expect(await find([yesterday, today], ["yesterday"])).toMatchObject({
      workout: { workout_id: "today" },
      ask: false,
    });
  });
});

describe("what the card says when Arnold asks back", () => {
  it("keeps the server's instructions to the model off the screen", () => {
    expect(
      cardMessage(
        "Es fehlen Angaben: Bankdrücken (Gewicht). Es wurde nichts gespeichert. Den Nutzer nach den fehlenden Werten fragen.",
      ),
    ).toBe("Es fehlen Angaben: Bankdrücken (Gewicht). Nichts gespeichert.");
    expect(cardMessage("Speicher nicht erreichbar.")).toBe(
      "Speicher nicht erreichbar.",
    );
  });

  it("names the unusual values and asks for exactly them", () => {
    const bench = proposal.exercises[0]!;
    const row = { kg: "800", reps: "8", done: true };
    expect(issueOf(bench, row)).toEqual({
      kind: "ask",
      text: "Ungewöhnlich hoch: 800 kg bei Bankdrücken. Stimmt das?",
      yes: "Ja, so speichern",
    });
    expect(issueOf(bench, { ...row, confirmed: true })).toBeNull();
    expect(issueOf(bench, { ...row, done: false })).toBeNull();
    expect(issueOf(bench, { ...row, kg: "0" })?.text).toBe(
      "0 kg bei Bankdrücken. Stimmt das?",
    );
  });

  it("offers to replace only an unambiguous saved training", () => {
    expect(savedTwinId(["workout_id=wo-1"])).toBe("wo-1");
    expect(savedTwinId(["workout_id=wo-1", "workout_id=wo-2"])).toBeNull();
    expect(savedTwinId([])).toBeNull();
  });
});

/* ------------------------------------------------ W5-06: holds, set times */

import {
  cardioInput,
  cardioTitle,
  cardioUnitsOf,
  holdsOf,
  isHold,
  rpeInput,
  runningText,
  setDuration,
  startSet,
  tick,
  utcNow,
} from "../src/views/model/training";
import { draftOf, dropDraft } from "../src/views/live/drafts";
import type { PlanContext } from "../src/shared/plan-contract";

const bodyweight = {
  load_basis: "bodyweight_only",
  execution_mode: "bilateral_simultaneous",
  implement_count: 1,
  reps_basis: "total",
} as const;

const holdProposal: SessionProposal = {
  plan_version_id: "pv-2",
  session_id: "s-core",
  session_name: "Rumpf",
  session_order: 1,
  exercises: [
    {
      plan_item_id: "pi-plank",
      exercise_id: "plank",
      exercise_name: "Plank",
      conventions: bodyweight,
      sets: [
        { reps: 0, load_kg: null, side: "both", duration_s: 45 },
        { reps: 0, load_kg: null, side: "both", duration_s: 45 },
        { reps: 0, load_kg: null, side: "both", duration_s: 45 },
      ],
      source: "plan",
      last_date: null,
      target_sets: 3,
      rep_min: null,
      rep_max: null,
      target_seconds: 45,
      missing: [],
    },
    {
      plan_item_id: "pi-raise",
      exercise_id: "raise",
      exercise_name: "Seitheben",
      conventions: { ...conventions, load_basis: "per_implement" },
      sets: [{ reps: 12, load_kg: 10, side: "both" }],
      source: "plan",
      last_date: null,
      target_sets: 1,
      rep_min: 12,
      rep_max: 15,
      missing: [],
    },
  ],
};
const T0 = new Date("2026-12-03T17:00:00Z");
const at = (seconds: number) => new Date(T0.getTime() + seconds * 1000);
const saveOptions = {
  requestId: "r1",
  date: "2026-12-03",
  timezone: "Europe/Berlin",
};

describe("hold exercises count seconds", () => {
  it("only an answer with target_seconds or duration_s makes a hold", () => {
    expect(isHold(holdProposal.exercises[0]!)).toBe(true);
    expect(isHold(holdProposal.exercises[1]!)).toBe(false);
    expect(holdsOf(holdProposal)).toEqual({ "pi-plank": 45 });
    // An ordinary session has no hold: the card looks as it did.
    expect(holdsOf(proposal)).toEqual({});
  });

  it("rows carry seconds instead of repetitions, ordinary rows stay as they were", () => {
    const rows = rowsOf(holdProposal);
    expect(rows["pi-plank"]![0]).toEqual({
      kg: "",
      reps: "0",
      seconds: "45",
      done: false,
    });
    expect(rows["pi-raise"]![0]).toEqual({ kg: "10", reps: "12", done: false });
  });

  it("stores duration_s with reps 0, never repetitions", () => {
    const row = {
      ...rowsOf(holdProposal)["pi-plank"]![0]!,
      seconds: "50",
      done: true,
    };
    const sent = setInput(holdProposal.exercises[0]!, row, 1);
    expect(LogSetSchema.parse(sent)).toMatchObject({ reps: 0, duration_s: 50 });
  });

  it("a ticked hold without seconds is named, one above ten minutes asked about", () => {
    const issue = (seconds: string) =>
      issueOf(holdProposal.exercises[0]!, {
        kg: "",
        reps: "0",
        seconds,
        done: true,
      })?.text;
    expect(issue("")).toBe(
      "Bei Plank fehlen die Sekunden eines erledigten Satzes.",
    );
    expect(issue("700")).toContain("700 Sekunden bei Plank");
  });

  it("a stored hold set comes back as seconds when an open training is continued", () => {
    const stored = {
      set_id: "st1",
      exercise_id: "plank",
      plan_item_id: "pi-plank",
      set_number: 1,
      status: "active",
      reps: 0,
      duration_s: 40,
      load_kg: null,
      started_at_utc: "2026-12-03T17:00:00Z",
      ended_at_utc: "2026-12-03T17:00:40Z",
    } as unknown as WorkoutContext["sets"][number];
    const row = storedRow(stored);
    expect(row).toMatchObject({ seconds: "40", done: true, setId: "st1" });
    expect(setDuration(row)).toBe("0:40");
  });
});

describe("set times come from the user's taps, never from estimates", () => {
  const base = { kg: "", reps: "0", seconds: "45", done: false };

  it("a tick without a start leaves the beginning empty", () => {
    const row = tick(base, true, at(60));
    expect(row.done).toBe(true);
    expect(row.startedAt).toBeUndefined();
    expect(row.endedAt).toBeUndefined();
    expect(setDuration(row)).toBeNull();
    expect(runningText(row, at(90))).toBeNull();
  });

  it("start shows the running time, the tick sets the end and shows the duration", () => {
    const started = startSet(base, T0);
    expect(started.startedAt).toBe("2026-12-03T17:00:00Z");
    expect(runningText(started, at(21))).toBe("läuft 0:21");
    const ended = tick(started, true, at(48));
    expect(ended.endedAt).toBe("2026-12-03T17:00:48Z");
    expect(setDuration(ended)).toBe("0:48");
    expect(runningText(ended, at(60))).toBeNull();
  });

  it("unticking removes the end but keeps the start", () => {
    const row = tick(tick(startSet(base, T0), true, at(48)), false, at(50));
    expect(row.endedAt).toBeUndefined();
    expect(row.startedAt).toBe("2026-12-03T17:00:00Z");
  });

  it("times are UTC without milliseconds", () => {
    expect(utcNow(new Date("2026-12-03T18:30:15.987Z"))).toBe(
      "2026-12-03T18:30:15Z",
    );
  });

  it("only a started set sends its times", () => {
    const [first, second] = rowsOf(holdProposal)["pi-plank"]!;
    const send = (row: typeof first) =>
      setInput(holdProposal.exercises[0]!, row!, 1)!;
    const timed = send(tick(startSet(first!, T0), true, at(48)));
    expect(LogSetSchema.parse(timed)).toMatchObject({
      duration_s: 45,
      started_at_utc: "2026-12-03T17:00:00Z",
      ended_at_utc: "2026-12-03T17:00:48Z",
    });
    const plain = send(tick(second!, true, at(120)));
    expect(plain).not.toHaveProperty("started_at_utc");
    expect(plain).not.toHaveProperty("ended_at_utc");
  });
});

it("the session's effort is sent only when chosen, 0 included", () => {
  expect(rpeInput(null)).toEqual({});
  expect(rpeInput(undefined)).toEqual({});
  expect(rpeInput(0)).toEqual({ session_rpe: 0 });
});

describe("a draft survives leaving the card", () => {
  it("keeps value and request id until a confirmed write", () => {
    const key = "test:w5-06";
    const draft = draftOf<{ rpe: number }>(key);
    draft.value = { rpe: 6 };
    const again = draftOf<{ rpe: number }>(key);
    expect(again).toBe(draft);
    dropDraft(key);
    expect(draftOf<{ rpe: number }>(key)).toMatchObject({ value: null });
    dropDraft(key);
  });
});

describe("cardio unit", () => {
  const context = {
    plan: {
      plan_version_id: "pv-2",
      cardio_sessions: [
        {
          plan_cardio_session_id: "c1",
          session_id: "s-cardio",
          session_name: "Cardio",
          session_order: 2,
          minutes: 30,
          intensity: "easy",
          modality: "bike",
          status: "active",
          row_revision: 1,
        },
        {
          plan_cardio_session_id: "c2",
          session_id: "s-cardio-2",
          session_name: "Rudern",
          session_order: 3,
          preferred_weekday: 2,
          minutes: 20,
          intensity: "hard",
          modality: "rowing",
          status: "active",
          row_revision: 1,
        },
        {
          plan_cardio_session_id: "c3",
          session_id: "s-cardio-3",
          session_name: "Alt",
          session_order: 4,
          minutes: 20,
          intensity: "hard",
          modality: "rowing",
          status: "removed",
          row_revision: 1,
        },
      ],
    },
  } as unknown as PlanContext;

  it("shows only what the answer carries and what is due", () => {
    expect(cardioUnitsOf(null, 1)).toEqual([]);
    expect(
      cardioUnitsOf(
        { plan: { plan_version_id: "x" } } as unknown as PlanContext,
        1,
      ),
    ).toEqual([]);
    expect(cardioUnitsOf(context, 1).map((c) => c.sessionId)).toEqual([
      "s-cardio",
    ]);
    expect(cardioUnitsOf(context, 2).map((c) => c.sessionId)).toEqual([
      "s-cardio",
      "s-cardio-2",
    ]);
  });

  it("is titled and stored as one cardio workout with minutes as typed", () => {
    const unit = cardioUnitsOf(context, 1)[0]!;
    expect(cardioTitle(unit)).toBe("Cardio: Rad, locker");
    const built = cardioInput(unit, "28", { ...saveOptions, sessionRpe: 4 });
    expect(built).toEqual({
      ok: true,
      input: {
        request_id: "r1",
        workout_date_local: "2026-12-03",
        timezone: "Europe/Berlin",
        plan_version_id: "pv-2",
        session_id: "s-cardio",
        kind: "cardio",
        minutes: 28,
        intensity: "easy",
        modality: "bike",
        session_rpe: 4,
      },
    });
    expect(cardioInput(unit, "", saveOptions).ok).toBe(false);
  });
});
