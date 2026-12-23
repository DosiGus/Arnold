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
/** What happens to the next writes: `lost` is stored without an answer. */
type Fault = "down" | "lost";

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
  return { runtime, context, proposal, faults, sent, make, training: make() };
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
