/** What the running training, its end and the routine checklist say. */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  MOBILITY_CATALOG,
  type MobilityExerciseId,
} from "../src/shared/mobility-catalog";
import type {
  ProposedExercise,
  WorkoutContext,
  WriteResponse,
} from "../src/shared/workout-contract";
import { TrainingScreen } from "../src/views/live/training-screen";
import { routineDay, type Routine } from "../src/views/model/mobility";
import {
  TrainingSync,
  type TrainingCalls,
} from "../src/views/model/training-sync";
import { SessionChecklist } from "../src/views/onboarding/screens";

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
  useViewState: (initial: unknown) => [initial, () => {}],
}));

const noop = () => {};
const bench: ProposedExercise = {
  plan_item_id: "pi-bench",
  exercise_id: "bench",
  exercise_name: "Bankdrücken",
  conventions: {
    load_basis: "total",
    execution_mode: "bilateral_simultaneous",
    implement_count: 1,
    reps_basis: "total",
  },
  sets: [
    { reps: 8, load_kg: 60, side: "both" },
    { reps: 8, load_kg: 60, side: "both" },
    { reps: 8, load_kg: 60, side: "both" },
  ],
  source: "progression",
  last_date: null,
  target_sets: 3,
  rep_min: 8,
  rep_max: 12,
  missing: [],
};

/** Every write is accepted, or none ever answered. */
const training = (answers: boolean) =>
  new TrainingSync({
    session: {
      plan_version_id: "pv-1",
      session_id: "s-1",
      session_name: "Push",
    },
    exercises: [bench],
    requestId: () => "r",
    today: () => "2026-12-20",
    timezone: "Europe/Berlin",
    calls: {
      // The one look before the end: the first set, as it was sent.
      read: async () =>
        ({
          workout: {
            status: "in_progress",
            row_revision: 1,
            workout_date_local: "2026-12-20",
          },
          sets: [
            {
              set_id: "set-0",
              row_revision: 1,
              status: "active",
              plan_item_id: "pi-bench",
              exercise_id: "bench",
              exercise_order: 1,
              set_number: 1,
              reps: 8,
              load_kg: 60,
              rir: null,
              side: "both",
            },
          ],
        }) as unknown as WorkoutContext,
      write: (_tool, args) =>
        answers
          ? Promise.resolve({
              result: {
                workout: {
                  workout_id: "w",
                  workout_date_local: "2026-12-20",
                  row_revision: 1,
                },
                sets: ((args.sets ?? []) as unknown[]).map((_, i) => ({
                  set_id: `set-${i}`,
                  row_revision: 1,
                })),
              },
            } as unknown as WriteResponse)
          : new Promise(() => {}),
    },
  });
const html = (t: TrainingSync, watch = false) =>
  renderToStaticMarkup(
    <TrainingScreen training={t} catalog={[]} watch={watch} onBack={noop} />,
  );
const row = (t: TrainingSync, i: number) =>
  t.snapshot().rows["pi-bench"]![i]!.id!;

describe("the running training", () => {
  it("speaks of the watch only when one is paired", () => {
    expect(html(training(false))).not.toContain("Uhr");
    expect(html(training(false), true)).toContain("Auf der Uhr");
  });

  it("names the open sets, offers no button that sounds like leaving, and a way to discard", async () => {
    const t = training(true);
    expect(html(t)).not.toContain("Training verwerfen");
    t.tick(row(t, 0), true);
    await t.work();
    const page = html(t);
    expect(page).toContain("2 Sätze sind noch offen");
    expect(page).toContain("Training beenden");
    expect(page).toContain("Training verwerfen");
    expect(page).toContain("Abgehakte Sätze sind gespeichert.");
    expect(page).not.toContain("Überspringen");
  });

  it("asks at the set itself, with changing first and the yes locked", () => {
    const t = training(false);
    t.edit(row(t, 1), { kg: "800" });
    t.tick(row(t, 1), true);
    const page = html(t);
    const at = page.indexOf(`data-row="${row(t, 1)}"`);
    const next = page.indexOf(`data-row="${row(t, 2)}"`);
    const change = page.indexOf('aria-label="Wert ändern: Bankdrücken Satz 2"');
    const yes = page.indexOf(
      'aria-label="Ja, so speichern: Bankdrücken Satz 2"',
    );
    expect(at).toBeGreaterThan(-1);
    expect(change).toBeGreaterThan(at);
    expect(yes).toBeGreaterThan(change);
    expect(next).toBeGreaterThan(yes);
    const button = page.slice(page.lastIndexOf("<button", yes), yes + 400);
    expect(button.slice(0, button.indexOf(">"))).toContain("disabled");
  });

  it("offers more sets, a swap and another exercise", () => {
    const page = html(training(false));
    for (const label of ["Satz hinzufügen", "Tauschen", "Übung hinzufügen"])
      expect(page).toContain(label);
  });

  it("names exercise and set at every tick", () => {
    const page = html(training(false));
    for (const n of [1, 2, 3])
      expect(page).toContain(
        `aria-label="Satz erledigt: Bankdrücken Satz ${n}"`,
      );
  });

  it("puts the cardio of the day above the buttons at the end", () => {
    const page = renderToStaticMarkup(
      <TrainingScreen
        training={training(false)}
        catalog={[]}
        watch={false}
        extra={<p>Cardio heute</p>}
        onBack={noop}
      />,
    );
    expect(page.indexOf("Cardio heute")).toBeGreaterThan(-1);
    expect(page.indexOf("Cardio heute")).toBeLessThan(
      page.indexOf("Training beenden"),
    );
  });

  it("ends with a summary and the way to the dashboard", async () => {
    const t = training(true);
    t.tick(row(t, 0), true);
    expect(await t.finish()).toBeNull();
    const page = html(t);
    expect(page).toContain("Training gespeichert.");
    expect(page).toContain("1 Übung · 1 Satz");
    expect(page).toContain("8 × 60 kg");
    expect(page).toContain("Zum Dashboard");
  });
});

it("says when a finished training counts, and leaves the end free to tap again", async () => {
  const t = training(true);
  t.tick(row(t, 0), true);
  await t.work();
  expect(html(t)).toContain("sobald du das Training beendest");
  // The end gets no answer.
  const lost = training(true);
  const calls = (
    lost as unknown as { options: { calls: { write: TrainingCalls["write"] } } }
  ).options.calls;
  const write = calls.write;
  calls.write = (tool, args) =>
    tool === "complete_workout"
      ? Promise.reject(new Error("timeout"))
      : write(tool, args);
  lost.tick(row(lost, 0), true);
  await lost.finish();
  const page = html(lost);
  expect(page).toContain("Das Beenden kam nicht an");
  const end = page.lastIndexOf("Training beenden");
  const button = page.slice(page.lastIndexOf("<button", end), end);
  expect(button).not.toMatch(/\sdisabled(=""|\s|>)|data-loading="true"/);
});

describe("the routine checklist", () => {
  const [a, b] = MOBILITY_CATALOG;
  const item = (id: string) => ({
    exercise_id: id as MobilityExerciseId,
    sides: 1,
    reps: null,
    seconds_per_side: 30,
  });
  const routine = {
    session_id: "s-m",
    session_name: "Morgenroutine",
    kind: "morning",
    minutes: 5,
    done: false,
    template: { items: [item(a!.id), item(b!.id)] },
  } as unknown as Routine;
  const page = (
    initial: Record<string, boolean>,
    saved = false,
    savedCount: number | null = null,
  ) =>
    renderToStaticMarkup(
      <SessionChecklist
        day={routineDay(routine)}
        onBack={noop}
        live={{
          initial,
          saved,
          savedCount,
          onChange: noop,
          onFinish: async () => null,
        }}
      />,
    );

  it("explains every exercise in a few words", () => {
    expect(page({})).toContain(a!.cue_de);
    expect(page({})).toContain(b!.cue_de);
  });

  it("can be saved in part and says so", () => {
    expect(page({ [a!.id]: true })).toContain("Eine Übung ist noch offen.");
    const part = page({}, true, 1);
    expect(part).toContain("1 von 2 Übungen");
    expect(part).not.toContain('aria-checked="true"');
    expect(page({}, true, 2)).toContain("Routine gespeichert.");
  });
});
