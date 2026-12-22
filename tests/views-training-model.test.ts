/**
 * The training card's model (src/views/model/training.ts): Arnold's proposal
 * becomes the card's rows, ticked sets become one log_workout input; unknown
 * weights stay unknown, untouched exercises are skipped, bad input is named.
 */
import { describe, expect, it } from "vitest";
import {
  LogSetSchema,
  LogWorkoutExerciseSchema,
  type SessionProposal,
  type WorkoutContext,
} from "../src/shared/workout-contract";
import {
  cardMessage,
  logWorkoutInput,
  newSetsOf,
  openWorkoutOf,
  resumeRows,
  rowsOf,
  savedTwinId,
  trainingDayOf,
  unusualQuestion,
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

const options = {
  requestId: "r-1",
  date: "2026-11-26",
  timezone: "Europe/Berlin",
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

  it("sends the ticked sets as typed, skips untouched exercises", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0] = { kg: "65", reps: "9", done: true };
    rows["pi-bench"]![1] = { kg: "62,5", reps: "8", done: false };
    const built = logWorkoutInput(proposal, rows, options);
    expect(built).toEqual({
      ok: true,
      input: {
        request_id: "r-1",
        workout_date_local: "2026-11-26",
        timezone: "Europe/Berlin",
        plan_version_id: "pv-1",
        session_id: "s-1",
        exercises: [
          { plan_item_id: "pi-bench", sets: [{ reps: 9, load_kg: 65 }] },
          { plan_item_id: "pi-dips", skip: true },
        ],
      },
    });
    if (built.ok)
      for (const e of built.input.exercises as unknown[])
        expect(LogWorkoutExerciseSchema.safeParse(e).success).toBe(true);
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

  it("sends the effort answer of an exercise as repetitions in reserve", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0] = { kg: "65", reps: "9", done: true };
    rows["pi-bench"]![1] = { kg: "65", reps: "8", done: true, effort: "some" };
    rows["pi-dips"]![0] = { kg: "", reps: "10", done: true, effort: "none" };
    const built = logWorkoutInput(proposal, rows, options);
    if (!built.ok) throw new Error(built.error);
    expect(built.input.exercises).toEqual([
      {
        plan_item_id: "pi-bench",
        sets: [
          { reps: 9, load_kg: 65 },
          { reps: 8, load_kg: 65 },
        ],
        effort_rir: 1,
      },
      { plan_item_id: "pi-dips", sets: [{ reps: 10 }], effort_rir: 0 },
    ]);
    for (const e of built.input.exercises as unknown[])
      expect(LogWorkoutExerciseSchema.safeParse(e).success).toBe(true);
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

    // The answer sits on the first row and is sent although more sets follow.
    const rows = rowsOf(heavy);
    rows["pi-bench"]![0] = { kg: "65", reps: "5", done: true, effort: "none" };
    rows["pi-bench"]![1] = { kg: "57,5", reps: "5", done: true };
    const built = logWorkoutInput(heavy, rows, options);
    if (!built.ok) throw new Error(built.error);
    expect((built.input.exercises as unknown[])[0]).toMatchObject({
      effort_rir: 0,
    });
    // An answer on the last row belongs to nothing here.
    rows["pi-bench"]![0] = { kg: "65", reps: "5", done: true };
    rows["pi-bench"]![1] = {
      kg: "57,5",
      reps: "5",
      done: true,
      effort: "some",
    };
    const other = logWorkoutInput(heavy, rows, options);
    if (!other.ok) throw new Error(other.error);
    expect((other.input.exercises as unknown[])[0]).not.toHaveProperty(
      "effort_rir",
    );
  });

  it("sends no effort without an answer or when the last set was not done", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0] = { kg: "65", reps: "9", done: true };
    // An answer left on a set that was unticked again does not count.
    rows["pi-bench"]![1] = {
      kg: "65",
      reps: "8",
      done: false,
      effort: "plenty",
    };
    rows["pi-dips"]![0] = { kg: "", reps: "10", done: true };
    const built = logWorkoutInput(proposal, rows, options);
    if (!built.ok) throw new Error(built.error);
    for (const e of built.input.exercises as Record<string, unknown>[])
      expect(e).not.toHaveProperty("effort_rir");
  });

  it("puts the effort answer on the last set of a continued training", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0] = { kg: "65", reps: "9", done: true };
    rows["pi-bench"]![1] = {
      kg: "65",
      reps: "8",
      done: true,
      effort: "plenty",
    };
    const built = newSetsOf(proposal, rows);
    if (!built.ok) throw new Error(built.error);
    expect(built.sets.map((s) => s.rir)).toEqual([undefined, 3]);
    for (const set of built.sets)
      expect(LogSetSchema.safeParse(set).success).toBe(true);
  });

  it("never sends a bodyweight set with a weight of 0", () => {
    const rows = rowsOf(proposal);
    rows["pi-dips"]![0]!.done = true;
    const built = logWorkoutInput(proposal, rows, options);
    expect(built.ok && built.input.exercises).toContainEqual({
      plan_item_id: "pi-dips",
      sets: [{ reps: 10 }],
    });
  });

  it("names a ticked set without repetitions or with a wrong weight", () => {
    const rows = rowsOf(proposal);
    rows["pi-bench"]![0] = { kg: "60", reps: "", done: true };
    expect(logWorkoutInput(proposal, rows, options)).toEqual({
      ok: false,
      error:
        "Bei Bankdrücken fehlen die Wiederholungen eines erledigten Satzes.",
    });
    rows["pi-bench"]![0] = { kg: "sechzig", reps: "8", done: true };
    expect(logWorkoutInput(proposal, rows, options).ok).toBe(false);
  });
});

describe("an open training", () => {
  const stored = [
    {
      status: "active",
      plan_item_id: "pi-bench",
      exercise_id: "bench",
      set_number: 1,
      load_kg: 60,
      reps: 9,
    },
  ] as unknown as WorkoutContext["sets"];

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
    expect(openWorkoutOf(context)?.workout_id).toBe("new");
  });

  it("keeps stored sets and sends only the newly ticked ones", () => {
    const rows = resumeRows(proposal, stored);
    expect(rows["pi-bench"]).toEqual([
      { kg: "60", reps: "9", done: true, stored: true },
      { kg: "62,5", reps: "8", done: false },
    ]);
    expect(newSetsOf(proposal, rows)).toEqual({ ok: true, sets: [] });
    rows["pi-bench"]![1]!.done = true;
    const built = newSetsOf(proposal, rows);
    if (!built.ok) throw new Error(built.error);
    expect(built.sets).toHaveLength(1);
    expect(LogSetSchema.parse(built.sets[0])).toMatchObject({
      plan_item_id: "pi-bench",
      reps: 8,
      load_kg: 62.5,
      set_type: "working",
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

  it("names the unusually high ticked values only", () => {
    const rows = rowsOf(proposal);
    const key = Object.keys(rows)[0]!;
    rows[key]![0] = { kg: "800", reps: "8", done: true };
    expect(unusualQuestion(proposal, rows)).toBe(
      "Ungewöhnlich hoch: 800 kg bei Bankdrücken. Stimmt das?",
    );
    rows[key]![0] = { kg: "800", reps: "8", done: false };
    expect(unusualQuestion(proposal, rows)).toBe(
      "Ein Wert ist ungewöhnlich hoch. Stimmt er?",
    );
  });

  it("asks about a weight of 0 kg on a barbell", () => {
    const rows = rowsOf(proposal);
    const key = Object.keys(rows)[0]!;
    rows[key]![0] = { kg: "0", reps: "8", done: true };
    expect(unusualQuestion(proposal, rows)).toBe(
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
  hasSetTimes,
  holdsOf,
  isHold,
  rpeInput,
  runningText,
  setDuration,
  startSet,
  tick,
  utcNow,
  type TrainingDraft,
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
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = {
      ...rows["pi-plank"]![0]!,
      seconds: "50",
      done: true,
    };
    const built = logWorkoutInput(holdProposal, rows, saveOptions);
    expect(built.ok && built.input.exercises).toEqual([
      { plan_item_id: "pi-plank", sets: [{ reps: 0, duration_s: 50 }] },
      { plan_item_id: "pi-raise", skip: true },
    ]);
    expect(
      LogWorkoutExerciseSchema.safeParse(
        built.ok && (built.input.exercises as unknown[])[0],
      ).success,
    ).toBe(true);
  });

  it("a ticked hold without seconds is named, not stored", () => {
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = {
      ...rows["pi-plank"]![0]!,
      seconds: "",
      done: true,
    };
    expect(logWorkoutInput(holdProposal, rows, saveOptions)).toEqual({
      ok: false,
      error: "Bei Plank fehlen die Sekunden eines erledigten Satzes.",
    });
  });

  it("asks about a hold above ten minutes before storing it", () => {
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = {
      ...rows["pi-plank"]![0]!,
      seconds: "700",
      done: true,
    };
    expect(unusualQuestion(holdProposal, rows)).toContain(
      "700 Sekunden bei Plank",
    );
  });

  it("a stored hold set comes back as seconds when an open training is continued", () => {
    const stored = [
      {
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
      },
    ] as unknown as WorkoutContext["sets"];
    const row = resumeRows(holdProposal, stored)["pi-plank"]![0]!;
    expect(row).toMatchObject({ seconds: "40", done: true, stored: true });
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

  it("only started sets send started_at_utc/ended_at_utc to log_workout_sets", () => {
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = tick(
      startSet(rows["pi-plank"]![0]!, T0),
      true,
      at(48),
    );
    rows["pi-plank"]![1] = tick(rows["pi-plank"]![1]!, true, at(120));
    expect(hasSetTimes(rows)).toBe(true);
    const built = newSetsOf(holdProposal, rows);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.sets).toHaveLength(2);
    expect(built.sets[0]).toMatchObject({
      reps: 0,
      duration_s: 45,
      started_at_utc: "2026-12-03T17:00:00Z",
      ended_at_utc: "2026-12-03T17:00:48Z",
    });
    expect(built.sets[1]).not.toHaveProperty("started_at_utc");
    expect(built.sets[1]).not.toHaveProperty("ended_at_utc");
    for (const set of built.sets)
      expect(LogSetSchema.safeParse(set).success).toBe(true);
  });

  it("without any start the plain log_workout path stays", () => {
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = tick(rows["pi-plank"]![0]!, true, at(48));
    expect(hasSetTimes(rows)).toBe(false);
  });
});

describe("session RPE is optional", () => {
  const ticked = () => {
    const rows = rowsOf(proposal);
    const first = Object.keys(rows)[0]!;
    rows[first]![0] = { ...rows[first]![0]!, done: true };
    return rows;
  };

  it("is sent only when chosen, 0 included", () => {
    expect(rpeInput(null)).toEqual({});
    expect(rpeInput(undefined)).toEqual({});
    expect(rpeInput(0)).toEqual({ session_rpe: 0 });
    for (const [rpe, sent] of [
      [null, false],
      [0, true],
      [7, true],
    ] as const) {
      const built = logWorkoutInput(proposal, ticked(), {
        ...saveOptions,
        sessionRpe: rpe,
      });
      expect(built.ok && "session_rpe" in built.input).toBe(sent);
    }
  });
});

describe("the running training survives leaving the card", () => {
  it("rows and the answer stay in the draft until a confirmed write", () => {
    const key = "test:w5-06";
    const draft = draftOf<TrainingDraft>(key);
    const rows = rowsOf(holdProposal);
    rows["pi-plank"]![0] = startSet(rows["pi-plank"]![0]!, T0);
    draft.value = { rows, rpe: 6 };
    // The card was left and opened again: the same draft, same request id.
    const again = draftOf<TrainingDraft>(key);
    expect(again.requestId).toBe(draft.requestId);
    expect(again.value?.rows["pi-plank"]![0]!.startedAt).toBe(
      "2026-12-03T17:00:00Z",
    );
    expect(again.value?.rpe).toBe(6);
    dropDraft(key);
    expect(draftOf<TrainingDraft>(key).value).toBeNull();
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
