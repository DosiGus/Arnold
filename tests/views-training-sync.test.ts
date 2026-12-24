/**
 * The running training of the card (src/views/model/training-sync.ts) against
 * the real write service: every tick is stored, nothing twice, nothing lost.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFixtureLogging } from "../src/server/workout/fixture";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import {
  WorkoutContextSchema,
  type WorkoutContext,
} from "../src/shared/workout-contract";
import { proposeActivePlan } from "../src/server/workout/proposal";
import {
  finishReplacement,
  replacementStep,
  ReplacementSchema,
  TrainingSync,
  UnsavedSchema,
  type TrainingCalls,
} from "../src/views/model/training-sync";
import {
  continuesToday,
  exercisesForWorkout,
  keyOf,
  proposalFor,
  summaryOf,
  type SaveQuestion,
} from "../src/views/model/training";

const TODAY = "2026-12-20";
const BENCH = "fixture-item-1";

type Runtime = ReturnType<typeof createFixtureLogging>;
/** What happens to the next writes: `lost` is stored without an answer, `fine` works. */
type Fault = "down" | "lost" | "fine";

/** `get_next_workout`, as mcp-workout.ts answers it. */
async function readContext(
  runtime: Runtime,
  { workout_id }: { workout_id?: string } = {},
): Promise<WorkoutContext> {
  const d = structuredClone(data(runtime));
  return WorkoutContextSchema.parse({
    tracker_id: d.config.tracker_id,
    workout: d.workouts.find((w) => w.workout_id === workout_id) ?? null,
    sets: d.sets.filter((s) => s.workout_id === workout_id),
    workouts: d.workouts.filter((w) => w.status === "in_progress"),
    proposals: proposeActivePlan(d),
    exercises: d.exercises.filter((e) => e.status === "active"),
    plans: d.plans,
    plan_items: d.planItems,
    write_mode: "fixture",
    can_write: true,
    can_correct_completed: true,
  });
}

async function card(
  runtime: Runtime = createFixtureLogging(),
  more: { separate?: boolean; date?: string } = {},
) {
  const { service } = runtime;
  const faults: Fault[] = [];
  const sent: { tool: string; args: Record<string, unknown> }[] = [];
  const calls: TrainingCalls = {
    async write(tool, args) {
      // As the host does it: arguments travel as JSON.
      const input = JSON.parse(JSON.stringify(args));
      sent.push({ tool, args: input });
      const fault = faults.shift();
      if (fault === "down") throw new Error("timeout");
      const answer = await {
        start_workout: () => service.startWorkout(input),
        log_workout_sets: () => service.logWorkoutSets(input),
        update_set: () => service.updateSet(input),
        void_set: () => service.voidSet(input),
        complete_workout: () => service.completeWorkout(input),
        cancel_workout: () => service.cancelWorkout(input),
        void_workout: () => service.execute("void_workout", input),
      }[tool]();
      if (fault === "lost") throw new Error("timeout");
      if (!answer.ok) throw answer.error;
      return answer;
    },
    read: (args) => readContext(runtime, args),
  };
  const context = await readContext(runtime);
  const proposal = proposalFor(context, "fixture-push")!;
  let id = 0;
  const run = Math.random().toString(36).slice(2);
  const make = (
    exercises = proposal.exercises as Parameters<
      typeof exercisesForWorkout
    >[0] extends infer P | null
      ? P extends { exercises: infer X }
        ? X
        : never
      : never,
  ) =>
    new TrainingSync({
      session: proposal,
      exercises,
      calls,
      requestId: () => `card-${run}-${++id}`,
      today: () => TODAY,
      timezone: "Europe/Berlin",
      ...more,
    });
  return {
    runtime,
    context,
    proposal,
    faults,
    sent,
    make,
    calls,
    training: make(),
  };
}

const rows = (t: TrainingSync, key = BENCH) => t.snapshot().rows[key]!;
const idle = async (t: TrainingSync) => {
  await vi.advanceTimersByTimeAsync(0);
  await t.work();
};
/** What is stored right now, without waiting for a timer. */
const data = (runtime: Runtime) =>
  (runtime.store as unknown as { dataset: ArnoldDataset }).dataset;
const active = (runtime: Runtime) =>
  data(runtime).sets.filter(
    (s) => s.status === "active" && s.created_at_utc > "2026-06",
  );
const trainings = (runtime: Runtime) =>
  data(runtime).workouts.filter((w) => w.workout_date_local === TODAY);
/** Weights the user knows, so that no question is asked. */
const fill = (t: TrainingSync, key = BENCH, kg = "60") => {
  for (const r of rows(t, key)) t.edit(r.id!, { kg, reps: "8" });
};

beforeEach(
  () => void vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] }),
);
afterEach(() => void vi.useRealTimers());

describe("ticks are stored as they happen", () => {
  it("only looking creates no training", async () => {
    const c = await card();
    fill(c.training);
    c.training.addSet(BENCH);
    await idle(c.training);
    c.training.leave();
    expect(c.sent).toEqual([]);
    expect(trainings(c.runtime)).toEqual([]);
  });

  it("the first tick opens the training and stores the set; a new card shows it", async () => {
    const c = await card();
    fill(c.training);
    c.training.tick(rows(c.training)[0]!.id!, true);
    await idle(c.training);
    expect(c.sent.map((s) => s.tool)).toEqual([
      "start_workout",
      "log_workout_sets",
    ]);
    expect(active(c.runtime)).toMatchObject([
      { load_kg: 60, reps: 8, set_number: 1, plan_item_id: BENCH },
    ]);
    // Reload: nothing but the server's answer.
    const next = (await card(c.runtime)).training;
    await next.open(trainings(c.runtime)[0]!.workout_id);
    expect(rows(next)[0]).toMatchObject({ kg: "60", reps: "8", done: true });
    expect(rows(next)[1]).toMatchObject({ done: false });
  });

  it("a set only started or typed is worth keeping when the card is left", async () => {
    const { training } = await card();
    expect(training.touched()).toBe(false);
    training.start(rows(training)[0]!.id!);
    expect(training.touched()).toBe(true);
  });

  it("quick taps are stored in order, each once", async () => {
    const c = await card();
    fill(c.training);
    for (const r of rows(c.training)) c.training.tick(r.id!, true);
    c.training.tick(rows(c.training)[0]!.id!, false);
    c.training.tick(rows(c.training)[0]!.id!, true);
    await idle(c.training);
    expect(active(c.runtime).map((s) => s.set_number)).toEqual(
      rows(c.training).map((_, i) => i + 1),
    );
    expect(trainings(c.runtime)).toHaveLength(1);
  });

  it("an unticked set no longer counts, a changed one is corrected", async () => {
    const c = await card();
    fill(c.training);
    const [first, second] = rows(c.training).map((r) => r.id!);
    c.training.tick(first!, true);
    c.training.tick(second!, true);
    await idle(c.training);
    c.training.tick(first!, false);
    c.training.edit(second!, { reps: "1" });
    c.training.edit(second!, { reps: "10" });
    await vi.advanceTimersByTimeAsync(1000);
    await idle(c.training);
    expect(active(c.runtime)).toMatchObject([{ set_number: 2, reps: 10 }]);
    expect(c.sent.filter((s) => s.tool === "update_set")).toHaveLength(1);
    // Ticked again it is stored again, at its place.
    c.training.tick(first!, true);
    await idle(c.training);
    expect(
      active(c.runtime)
        .map((s) => s.set_number)
        .sort(),
    ).toEqual([1, 2]);
  });
});

describe("lost answers and failures", () => {
  it.each([0, 1])(
    "an answer lost at write %i is asked for again, nothing twice",
    async (n) => {
      const c = await card();
      fill(c.training);
      c.faults.push(...Array<Fault>(n).fill("lost"), "lost");
      c.training.tick(rows(c.training)[0]!.id!, true);
      await idle(c.training);
      for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(30_000);
      await idle(c.training);
      expect(trainings(c.runtime)).toHaveLength(1);
      expect(active(c.runtime)).toHaveLength(1);
      expect(c.training.snapshot().failure).toBeNull();
    },
  );

  it("without a connection the tick stays, says so and goes out later", async () => {
    const c = await card();
    fill(c.training);
    c.faults.push("down", "down");
    c.training.tick(rows(c.training)[0]!.id!, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(rows(c.training)[0]!.done).toBe(true);
    expect(c.training.snapshot().failure).toContain("Noch nicht gespeichert");
    expect(c.training.unsaved()?.sets).toHaveLength(1);
    await c.training.work();
    await c.training.work();
    expect(active(c.runtime)).toHaveLength(1);
    expect(c.training.unsaved()).toBeNull();
  });

  it("a card closed before the answer came does not store the set again", async () => {
    const c = await card();
    fill(c.training);
    c.training.tick(rows(c.training)[0]!.id!, true);
    await idle(c.training);
    c.faults.push("lost");
    c.training.tick(rows(c.training)[1]!.id!, true);
    await vi.advanceTimersByTimeAsync(0);
    const unsaved = UnsavedSchema.parse(
      JSON.parse(JSON.stringify(c.training.unsaved())),
    );
    expect(unsaved.sets).toMatchObject([{ set: 2, kg: "60", reps: "8" }]);
    expect(JSON.stringify(unsaved)).not.toContain("fixture-");
    const next = await card(c.runtime);
    await next.training.open(trainings(c.runtime)[0]!.workout_id);
    next.training.restore(unsaved, next.context.exercises);
    await idle(next.training);
    expect(active(c.runtime)).toHaveLength(2);
  });

  it("ticks that never arrived come back after a reload and wait for the user", async () => {
    const c = await card();
    fill(c.training);
    c.faults.push("down");
    c.training.tick(rows(c.training)[0]!.id!, true);
    await vi.advanceTimersByTimeAsync(0);
    const unsaved = c.training.unsaved()!;
    const runtime = createFixtureLogging();
    const next = await card(runtime, { date: unsaved.date });
    next.training.restore(unsaved, next.context.exercises);
    expect(rows(next.training)[0]).toMatchObject({ done: true, kg: "60" });
    expect(next.training.snapshot().failure).toContain(
      "noch nicht gespeichert",
    );
    expect(next.sent).toEqual([]);
    await next.training.work();
    expect(active(runtime)).toHaveLength(1);
  });

  it("two cards of the same session write into one training", async () => {
    const a = await card();
    const b = await card(a.runtime);
    fill(a.training);
    fill(b.training, BENCH, "70");
    a.training.tick(rows(a.training)[0]!.id!, true);
    await idle(a.training);
    b.training.tick(rows(b.training)[1]!.id!, true);
    await idle(b.training);
    expect(trainings(a.runtime)).toHaveLength(1);
    expect(active(a.runtime).map((s) => s.load_kg)).toEqual([60, 70]);
    expect(rows(b.training)[0]).toMatchObject({ kg: "60", done: true });
  });

  it("a training closed elsewhere names what is missing and can store it on its own", async () => {
    const a = await card();
    fill(a.training);
    a.training.tick(rows(a.training)[0]!.id!, true);
    await idle(a.training);
    const b = await card(a.runtime);
    await b.training.open(trainings(a.runtime)[0]!.workout_id);
    expect(await b.training.finish()).toBeNull();
    a.training.tick(rows(a.training)[1]!.id!, true);
    await idle(a.training);
    expect(a.training.snapshot()).toMatchObject({
      phase: "closed",
      failure: expect.stringContaining("1 Satz von hier ist nicht gespeichert"),
    });
    a.training.detach();
    await idle(a.training);
    expect(active(a.runtime)).toHaveLength(2);
    expect(trainings(a.runtime)).toHaveLength(2);
  });
});

describe("values that need a second look", () => {
  it("an unusual value waits at its set, the others are stored", async () => {
    const c = await card();
    fill(c.training);
    const [first, second] = rows(c.training);
    c.training.edit(first!.id!, { kg: "800" });
    c.training.tick(first!.id!, true);
    c.training.tick(second!.id!, true);
    await idle(c.training);
    expect(active(c.runtime)).toHaveLength(1);
    const exercise = c.training.snapshot().exercises[0]!;
    expect(c.training.issue(exercise, rows(c.training)[0]!)).toMatchObject({
      kind: "ask",
      text: expect.stringContaining("800 kg"),
    });
    expect(await c.training.finish()).toContain("800 kg");
    expect(c.training.snapshot().attention?.id).toBe(first!.id);
    c.training.confirm(first!.id!);
    await idle(c.training);
    expect(
      active(c.runtime)
        .map((s) => s.load_kg)
        .sort(),
    ).toEqual([60, 800]);
    expect(c.sent.filter((s) => s.args.confirm_unusual_values).length).toBe(1);
  });

  it("a yes counts for that value only", async () => {
    const c = await card();
    fill(c.training);
    const id = rows(c.training)[0]!.id!;
    c.training.edit(id, { kg: "800" });
    c.training.confirm(id);
    c.training.edit(id, { kg: "900" });
    c.training.tick(id, true);
    await idle(c.training);
    expect(active(c.runtime)).toHaveLength(0);
  });

  it("a missing weight is named at the set and never stored as 0", async () => {
    const c = await card();
    const id = rows(c.training)[0]!.id!;
    c.training.edit(id, { kg: "", reps: "8" });
    c.training.tick(id, true);
    await idle(c.training);
    expect(c.sent).toEqual([]);
    expect(await c.training.finish()).toBe(
      "Bei Demo Bankdrücken fehlt das Gewicht eines erledigten Satzes.",
    );
    c.training.edit(id, { kg: "62,5" });
    expect(await c.training.finish()).toBeNull();
    expect(active(c.runtime)).toMatchObject([{ load_kg: 62.5 }]);
  });
});

describe("the end", () => {
  const done = async (runtime?: Runtime) => {
    const c = await card(runtime);
    fill(c.training);
    c.training.tick(rows(c.training)[0]!.id!, true);
    return c;
  };

  it("finishes without an effort answer and with open sets", async () => {
    const c = await done();
    expect(await c.training.finish()).toBeNull();
    expect(c.training.snapshot().phase).toBe("saved");
    const [w] = trainings(c.runtime);
    expect(w).toMatchObject({ status: "completed" });
    expect(w!.session_rpe ?? null).toBeNull();
    const { exercises, rows: all } = c.training.snapshot();
    expect(summaryOf(exercises, all)).toMatchObject({
      text: "1 Übung · 1 Satz",
      items: [{ name: "Demo Bankdrücken", line: "8 × 60 kg" }],
    });
  });

  it("sends the effort when it was chosen, 0 included", async () => {
    const c = await done();
    c.training.setRpe(0);
    await c.training.finish();
    expect(trainings(c.runtime)[0]!.session_rpe).toBe(0);
  });

  it("an end without an answer is repeated, not doubled", async () => {
    const c = await done();
    await idle(c.training);
    c.faults.push("lost");
    expect(await c.training.finish()).toContain("kam nicht an");
    expect(await c.training.finish()).toBeNull();
    expect(trainings(c.runtime)).toHaveLength(1);
  });

  it("asks when the session is already saved for the day; replacing keeps one", async () => {
    const first = await done();
    await first.training.finish();
    const c = await done(first.runtime);
    const asked = (await c.training.finish()) as SaveQuestion;
    expect(asked.choices.map((x) => x.label)).toEqual([
      "Gespeichertes ersetzen",
      "Zusätzlich speichern",
      "Abbrechen",
    ]);
    expect(await asked.choices[0]!.run!()).toBeNull();
    expect(
      trainings(c.runtime)
        .map((w) => w.status)
        .sort(),
    ).toEqual(["completed", "voided"]);
  });

  it("discarding cancels the training, also after a lost start", async () => {
    const c = await done();
    c.faults.push("lost");
    await vi.advanceTimersByTimeAsync(0);
    expect(await c.training.discard()).toBeNull();
    expect(trainings(c.runtime).map((w) => w.status)).toEqual(["cancelled"]);
    expect(c.training.snapshot().phase).toBe("discarded");
  });

  it("only today's open training of the session goes on by itself", () => {
    const open = { workout_date_local: TODAY, session_id: "s" };
    expect(continuesToday(open, "s", TODAY)).toBe(true);
    expect(continuesToday(open, "other", TODAY)).toBe(false);
    expect(continuesToday(open, "s", "2026-12-21")).toBe(false);
  });
});

describe("changes for today only", () => {
  const other = (c: { context: WorkoutContext }, id: string) =>
    c.context.exercises.find((e) => e.exercise_id === id)!;

  it("adds a set and an exercise; the plan stays", async () => {
    const c = await card();
    const plan = JSON.stringify(data(c.runtime).planItems);
    fill(c.training);
    const before = rows(c.training).length;
    c.training.addSet(BENCH);
    expect(rows(c.training)).toHaveLength(before + 1);
    c.training.tick(rows(c.training).at(-1)!.id!, true);
    c.training.add(other(c, "fixture-row"));
    const key = "extra-fixture-row";
    expect(rows(c.training, key).map((r) => r.side)).toEqual(["left", "right"]);
    fill(c.training, key, "20");
    for (const r of rows(c.training, key)) c.training.tick(r.id!, true);
    await idle(c.training);
    expect(
      active(c.runtime).map((s) => [s.exercise_id, s.set_number, s.side]),
    ).toEqual([
      ["fixture-bench", before + 1, "both"],
      ["fixture-row", 1, "left"],
      ["fixture-row", 1, "right"],
    ]);
    expect(JSON.stringify(data(c.runtime).planItems)).toBe(plan);
  });

  it("a swap takes the open sets over, without the weight, and survives a new chat", async () => {
    const c = await card();
    fill(c.training);
    const count = rows(c.training).length;
    c.training.swap(BENCH, other(c, "fixture-pullup"));
    const key = "extra-fixture-pullup";
    expect(rows(c.training, key)).toHaveLength(count);
    expect(c.training.snapshot().rows[BENCH]).toBeUndefined();
    // Taken back while nothing is ticked.
    c.training.removeExercise(key);
    expect(rows(c.training)).toHaveLength(count);
    c.training.swap(BENCH, other(c, "fixture-pullup"));
    c.training.edit(rows(c.training, key)[0]!.id!, { reps: "6" });
    c.training.tick(rows(c.training, key)[0]!.id!, true);
    await idle(c.training);
    expect(active(c.runtime)).toMatchObject([
      { exercise_id: "fixture-pullup", plan_item_id: null, load_kg: null },
    ]);
    const next = await card(c.runtime);
    const open = trainings(c.runtime)[0]!;
    const t = next.make(
      exercisesForWorkout(
        next.proposal,
        open,
        next.context.plan_items,
      ) as never,
    );
    await t.open(open.workout_id);
    expect(t.snapshot().exercises.map(keyOf)).not.toContain(BENCH);
    expect(t.snapshot().exercises[0]).toMatchObject({
      exercise_id: "fixture-pullup",
      replaces: "Demo Bankdrücken",
    });
  });

  it("sets already done stay with the exercise they were done with", async () => {
    const c = await card();
    fill(c.training);
    const count = rows(c.training).length;
    c.training.tick(rows(c.training)[0]!.id!, true);
    c.training.swap(BENCH, other(c, "fixture-row"));
    await idle(c.training);
    expect(rows(c.training)).toHaveLength(1);
    expect(rows(c.training, "extra-fixture-row")).toHaveLength((count - 1) * 2);
    expect(rows(c.training, "extra-fixture-row")[0]!.kg).toBe("");
    expect(active(c.runtime)).toHaveLength(1);
  });
});

describe("a training without a plan behind it", () => {
  it("shows its stored sets and goes on", async () => {
    const runtime = createFixtureLogging();
    const c = await card(runtime);
    const started = await runtime.service.startWorkout({
      request_id: "free",
      workout_date_local: TODAY,
      timezone: "Europe/Berlin",
      session_name: "Freies Training",
    });
    const id = started.result!.workout!.workout_id;
    await runtime.service.logWorkoutSets({
      request_id: "free-sets",
      workout_id: id,
      sets: [
        {
          exercise_id: "fixture-curl",
          set_type: "working",
          reps: 10,
          reps_basis: "total",
          load_kg: 12,
          load_basis: "per_implement",
          implement_count: 2,
          execution_mode: "alternating",
          side: "alternating",
        },
      ],
    });
    const t = c.make([] as never);
    await t.open(id);
    const key = keyOf(t.snapshot().exercises[0]!);
    expect(rows(t, key)).toMatchObject([{ kg: "12", reps: "10", done: true }]);
    t.addSet(key);
    t.tick(rows(t, key)[1]!.id!, true);
    await idle(t);
    expect(active(runtime).map((s) => s.set_number)).toEqual([1, 2]);
  });
});

describe("an end without an answer", () => {
  const ready = async () => {
    const c = await card();
    fill(c.training);
    c.training.tick(rows(c.training)[0]!.id!, true);
    await idle(c.training);
    return c;
  };
  const sentIds = (c: Awaited<ReturnType<typeof ready>>, tool: string) =>
    new Set(
      c.sent.filter((s) => s.tool === tool).map((s) => s.args.request_id),
    );

  it.each(["finish", "discard"] as const)(
    "%s can be tapped again, also long after the last automatic try",
    async (way) => {
      const c = await ready();
      c.faults.push(...Array<Fault>(40).fill("down"));
      await c.training[way]();
      expect(c.training.snapshot()).toMatchObject({
        closing: false,
        pending: way,
        ending: true,
      });
      await vi.advanceTimersByTimeAsync(3_600_000);
      expect(c.training.snapshot().closing).toBe(false);
      c.faults.length = 0;
      expect(await c.training[way]()).toBeNull();
      expect(
        sentIds(c, way === "finish" ? "complete_workout" : "cancel_workout")
          .size,
      ).toBe(1);
      expect(trainings(c.runtime).map((w) => w.status)).toEqual([
        way === "finish" ? "completed" : "cancelled",
      ]);
    },
  );

  it("replacing takes the old training back only after the new one is saved", async () => {
    const first = await ready();
    await first.training.finish();
    const c = await card(first.runtime);
    fill(c.training);
    c.training.tick(rows(c.training)[1]!.id!, true);
    const asked = (await c.training.finish()) as SaveQuestion;
    // complete arrives, void does not.
    const run = asked.choices[0]!.run!;
    c.faults.push("lost", "down");
    expect(await run()).toContain("kam nicht an");
    expect(trainings(c.runtime).map((w) => w.status)).toEqual([
      "completed",
      "completed",
    ]);
    c.faults.length = 0;
    c.faults.push("down");
    await c.training.finish();
    expect(await c.training.finish()).toBeNull();
    expect(trainings(c.runtime).map((w) => w.status)).toEqual([
      "voided",
      "completed",
    ]);
  });
});

describe("a reload between finishing and taking back", () => {
  /** Changes the nth training of today behind the service's back. */
  const change = (
    runtime: Runtime,
    n: number,
    values: Partial<ArnoldDataset["workouts"][number]>,
  ) => {
    const id = trainings(runtime)[n]!.workout_id;
    const store = runtime.store as unknown as { dataset: ArnoldDataset };
    store.dataset = {
      ...store.dataset,
      workouts: store.dataset.workouts.map((w) =>
        w.workout_id === id ? { ...w, ...values } : w,
      ),
    };
  };
  /** The new training is finished, taking back the old one never arrived. */
  const cut = async (fault: Fault) => {
    const one = async (runtime?: Runtime) => {
      const c = await card(runtime);
      fill(c.training);
      c.training.tick(rows(c.training)[0]!.id!, true);
      await idle(c.training);
      return c;
    };
    const first = await one();
    await first.training.finish();
    // As if the watch had recorded it.
    change(first.runtime, 0, {
      client_session_id: "recording-1",
      created_at_utc: `${TODAY}T07:00:00.000Z`,
    });
    const c = await one(first.runtime);
    const asked = (await c.training.finish()) as SaveQuestion;
    expect(asked.question).not.toContain("Uhr");
    expect(c.training.replacement()).toBeNull();
    const notes: unknown[] = [];
    c.training.subscribe(() => notes.push(c.training.replacement()));
    c.faults.push("lost", "fine", fault);
    await asked.choices[0]!.run!();
    // Known before the end goes out, not only once it has arrived.
    expect(notes[0]).not.toBeNull();
    c.faults.push(...Array<Fault>(9).fill("down"));
    await c.training.finish();
    const note = ReplacementSchema.parse(
      JSON.parse(JSON.stringify(c.training.replacement())),
    );
    for (const w of trainings(c.runtime))
      expect(JSON.stringify(note)).not.toContain(w.workout_id);
    const next = await card(first.runtime);
    const catchUp = (requestId = "again", stands = () => true) =>
      finishReplacement(
        note,
        {
          ...next.calls,
          stands,
          completedOn: async (date) =>
            data(next.runtime)
              .workouts.filter(
                (w) =>
                  w.workout_date_local === date && w.status === "completed",
              )
              .map((w) => w.workout_id),
        },
        requestId,
      );
    return { next, note, catchUp, runtime: first.runtime };
  };
  const statuses = (runtime: Runtime) =>
    trainings(runtime).map((w) => [w.status, w.client_session_id ?? null]);
  const REPLACED = [
    ["voided", "recording-1"],
    ["completed", "recording-1"],
  ];

  it("is caught up on without asking again, with the watch's recording", async () => {
    const { next, catchUp, runtime } = await cut("down");
    expect(statuses(runtime).map(([s]) => s)).toEqual([
      "completed",
      "completed",
    ]);
    // Without an answer it stays to be done, with the same request.
    next.faults.push("down");
    await expect(catchUp()).rejects.toThrow("timeout");
    next.faults.push("lost");
    await expect(catchUp()).rejects.toThrow("timeout");
    expect(await catchUp()).toEqual({ done: false, failure: null });
    expect(statuses(runtime)).toEqual(REPLACED);
    expect(new Set(next.sent.map((s) => s.args.request_id)).size).toBe(1);
  });

  it("does nothing when only the answer was lost", async () => {
    const { next, catchUp, runtime } = await cut("lost");
    expect(await catchUp()).toEqual({ done: false, failure: null });
    expect(next.sent).toEqual([]);
    expect(statuses(runtime)).toEqual(REPLACED);
  });

  it("never takes the old one back while the new one is not finished", async () => {
    const { next, catchUp, runtime } = await cut("down");
    change(runtime, 1, { status: "cancelled" });
    expect(await catchUp()).toEqual({ done: false, failure: null });
    expect(next.sent).toEqual([]);
  });

  it("leaves both when the old one changed since the decision, or something else was decided", async () => {
    const { next, catchUp, runtime } = await cut("down");
    expect(await catchUp("other", () => false)).toEqual({
      done: false,
      failure: null,
    });
    const { row_revision } = trainings(runtime)[0]!;
    change(runtime, 0, { row_revision: row_revision + 1 });
    expect(await catchUp()).toEqual({ done: false, failure: null });
    expect(next.sent).toEqual([]);
    expect(statuses(runtime).map(([s]) => s)).toEqual([
      "completed",
      "completed",
    ]);
  });

  it("is only caught up on the day of the decision, and not beside a training in memory", async () => {
    const { note } = await cut("down");
    const step = (n: unknown, today = TODAY, running = false) =>
      replacementStep(n, { today, running }).step;
    expect(note.decided_on).toBe(TODAY);
    expect(step(note)).toBe("go");
    expect(step(note, TODAY, true)).toBe("wait");
    expect(step(note, "2026-12-21")).toBe("drop");
    expect(step({ date: TODAY })).toBe("drop");
    expect(step(null)).toBe("none");
  });

  it.each(["Zusätzlich speichern", "Gespeichertes ersetzen", "discard"])(
    "a note from before the reload does not outlive a new decision: %s",
    async (way) => {
      const done = async (runtime?: Runtime) => {
        const c = await card(runtime);
        fill(c.training);
        c.training.tick(rows(c.training)[0]!.id!, true);
        await idle(c.training);
        return c;
      };
      const first = await done();
      await first.training.finish();
      // The card state, kept the way the card does it.
      let note: unknown = null;
      const keep = (t: TrainingSync) =>
        t.subscribe(() => {
          const next = t.replacementNote();
          if (next !== undefined) note = next;
        });
      const c = await done(first.runtime);
      keep(c.training);
      const asked = (await c.training.finish()) as SaveQuestion;
      c.faults.push(...Array<Fault>(9).fill("down"));
      await asked.choices[0]!.run!();
      expect(note).not.toBeNull();
      // Reload: the training is still open and goes on.
      const again = (await card(first.runtime)).training;
      keep(again);
      await again.open(trainings(first.runtime)[1]!.workout_id);
      expect(note).not.toBeNull();
      if (way === "discard") await again.discard();
      else {
        const question = (await again.finish()) as SaveQuestion;
        expect(note).toBeNull();
        await question.choices.find((x) => x.label === way)!.run!();
      }
      expect(note).toBeNull();
      expect(trainings(first.runtime).map((w) => w.status)).toEqual(
        {
          "Zusätzlich speichern": ["completed", "completed"],
          "Gespeichertes ersetzen": ["voided", "completed"],
          discard: ["completed", "cancelled"],
        }[way],
      );
    },
  );

  it("a refusal says what to do in the chat", async () => {
    const { next, catchUp } = await cut("down");
    next.calls.write = () =>
      Promise.reject({ code: "AUTHORIZATION_REQUIRED", retryable: false });
    expect((await catchUp()).failure).toContain("Sag im Chat");
  });
});

describe("two cards and the same set", () => {
  /** One set stored with 50 kg, open on card A and card B. */
  const both = async () => {
    const a = await card();
    fill(a.training, BENCH, "50");
    a.training.tick(rows(a.training)[0]!.id!, true);
    await idle(a.training);
    const b = await card(a.runtime);
    await b.training.open(trainings(a.runtime)[0]!.workout_id);
    return { a, b };
  };
  const change = async (c: Awaited<ReturnType<typeof card>>, kg: string) => {
    c.training.edit(rows(c.training)[0]!.id!, { kg });
    await vi.advanceTimersByTimeAsync(1000);
  };
  const issue = (t: TrainingSync) =>
    t.issue(t.snapshot().exercises[0]!, rows(t)[0]!);

  it("an old value from the card state asks instead of overwriting a newer one", async () => {
    const { a, b } = await both();
    a.faults.push(...Array<Fault>(5).fill("down"));
    await change(a, "60");
    const unsaved = a.training.unsaved()!;
    await change(b, "72,5");
    const again = await card(a.runtime);
    await again.training.open(trainings(a.runtime)[0]!.workout_id);
    again.training.restore(unsaved, again.context.exercises);
    await idle(again.training);
    expect(active(a.runtime)).toMatchObject([{ load_kg: 72.5 }]);
    expect(rows(again.training)[0]!.kg).toBe("72,5");
    expect(issue(again.training)).toMatchObject({
      kind: "conflict",
      keep: "8 × 72,5 kg",
      yes: "8 × 60 kg",
    });
    // Undecided it is still backed up, and the training does not end.
    expect(again.training.unsaved()?.sets).toMatchObject([{ kg: "60" }]);
    expect(await again.training.finish()).toContain("Was stimmt?");
    again.training.resolve(rows(again.training)[0]!.id!, true);
    await idle(again.training);
    expect(active(a.runtime)).toMatchObject([{ load_kg: 60 }]);
    expect(again.training.unsaved()).toBeNull();
  });

  it("the stored value can be kept", async () => {
    const { a, b } = await both();
    await change(b, "72,5");
    await change(a, "60");
    await idle(a.training);
    expect(issue(a.training)?.kind).toBe("conflict");
    a.training.resolve(rows(a.training)[0]!.id!, false);
    expect(await a.training.finish()).toBeNull();
    expect(active(a.runtime)).toMatchObject([{ load_kg: 72.5 }]);
  });

  it("a set changed elsewhere is not removed without asking", async () => {
    const { a, b } = await both();
    await change(b, "72,5");
    a.training.tick(rows(a.training)[0]!.id!, false);
    await idle(a.training);
    expect(active(a.runtime)).toHaveLength(1);
    expect(issue(a.training)?.kind).toBe("conflict");
    a.training.resolve(rows(a.training)[0]!.id!, true);
    await idle(a.training);
    expect(active(a.runtime)).toHaveLength(0);
  });

  it("the summary shows what is stored, not what this card last saw", async () => {
    const { a, b } = await both();
    await change(b, "72,5");
    b.training.edit(rows(b.training)[1]!.id!, { kg: "70", reps: "8" });
    b.training.tick(rows(b.training)[1]!.id!, true);
    await idle(b.training);
    expect(await a.training.finish()).toBeNull();
    const { exercises, rows: all } = a.training.snapshot();
    expect(summaryOf(exercises, all)).toMatchObject({
      text: "1 Übung · 2 Sätze",
      items: [{ line: expect.stringContaining("8 × 72,5 kg") }],
    });
  });

  it("the own value after a lost answer is no conflict", async () => {
    const { a } = await both();
    a.faults.push("lost");
    await change(a, "60");
    await change(a, "62,5");
    await a.training.open(trainings(a.runtime)[0]!.workout_id);
    await idle(a.training);
    expect(issue(a.training)).toBeNull();
    expect(active(a.runtime)).toMatchObject([{ load_kg: 62.5 }]);
  });
});

describe("nothing left behind, nothing lost", () => {
  it("a tick taken back at once leaves a training the next tick uses again", async () => {
    const c = await card();
    fill(c.training);
    const id = rows(c.training)[0]!.id!;
    c.training.tick(id, true);
    c.training.tick(id, false);
    await idle(c.training);
    expect(active(c.runtime)).toHaveLength(0);
    const next = await card(c.runtime);
    fill(next.training);
    next.training.tick(rows(next.training)[0]!.id!, true);
    await idle(next.training);
    expect(trainings(c.runtime)).toHaveLength(1);
    expect(active(c.runtime)).toHaveLength(1);
  });

  it("ticks of a training closed elsewhere stay backed up until decided", async () => {
    const a = await card();
    fill(a.training);
    a.training.tick(rows(a.training)[0]!.id!, true);
    await idle(a.training);
    const b = await card(a.runtime);
    await b.training.open(trainings(a.runtime)[0]!.workout_id);
    await b.training.finish();
    a.training.tick(rows(a.training)[1]!.id!, true);
    await idle(a.training);
    expect(a.training.snapshot().phase).toBe("closed");
    expect(a.training.unsaved()?.sets).toMatchObject([{ set: 2, kg: "60" }]);
    a.training.abandon();
    expect(a.training.unsaved()).toBeNull();
    expect(a.training.snapshot().phase).toBe("discarded");
  });
});
