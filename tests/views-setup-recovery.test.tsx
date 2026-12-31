/**
 * The setup card against what goes wrong around it: a host that delivers the
 * opening result in parts, a value the app changed under the wheel, a second
 * tap after "Weiter", a question passed over, a goal added on the plan card
 * and answers kept after a "no".
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { openingResultOf } from "../src/views/arnold-client";
import { EMPTY, viewOf } from "../src/views/demo/model";
import {
  addedGoalText,
  proposalSessionsOf,
  cardProfileOf,
  cardViewOf,
  patchOf,
} from "../src/views/model/onboarding";
import { AnswersKeptNotice } from "../src/views/onboarding/answers-kept";
import Onboarding, { recoveryDelayOf } from "../src/views/onboarding/index";
import { STEP_LOCK_MS, stepLock } from "../src/views/onboarding/question-flow";
import { PlanStep, ProfileStep } from "../src/views/onboarding/steps";
import {
  WHEEL_REST_MS,
  wheelIndexOf,
  wheelSync,
} from "../src/views/onboarding/wheel";
import {
  addedGoalOf,
  goalExercises,
  withAddedGoal,
} from "../src/views/model/setup-goal-form";
import { AddedGoalSchema } from "../src/shared/onboarding-contract";
import { mergeProfile } from "../src/shared/onboarding-profile";
import { emptyProfile } from "./helpers/stresstest-plan";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const host = vi.hoisted(() => ({
  info: { isPending: true } as Record<string, unknown>,
}));
vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => host.info,
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));
vi.mock("../src/views/use-host-theme.js", () => ({ useHostTheme: () => {} }));

const noop = () => {};

describe("the opening result (B5)", () => {
  const schema = z.strictObject({ state: z.string() });
  const read = (info: Parameters<typeof openingResultOf>[2]) =>
    openingResultOf("show_arnold_onboarding", schema, info, "view");

  it("is incomplete, not failed, while parts are missing", () => {
    expect(read({ isPending: true }).status).toBe("pending");
    // The short output is there, the card's view in the metadata is not.
    const output = { status: "draft_ready" };
    expect(read({ isPending: false, output }).status).toBe("incomplete");
    expect(
      read({ isPending: false, output: null, responseMetadata: {} }).status,
    ).toBe("incomplete");
    expect(
      read({
        isPending: false,
        output,
        responseMetadata: { arnold: { view: { state: "da" } } },
      }),
    ).toEqual({ status: "ok", data: { state: "da" } });
  });

  it("stays an error when Arnold reported one", () => {
    expect(
      read({
        isPending: false,
        output: null,
        responseMetadata: { arnold: { code: "AUTH_REQUIRED" } },
      }),
    ).toMatchObject({ status: "error", error: { code: "AUTH_REQUIRED" } });
  });

  it("lets the card wait and read the state itself", () => {
    expect(recoveryDelayOf("incomplete")).toBeLessThan(3000);
    expect(recoveryDelayOf("pending")).toBeGreaterThan(10_000);
    expect(recoveryDelayOf("error")).toBeNull();
    host.info = { isPending: false, output: { status: "x" } };
    const waiting = renderToStaticMarkup(<Onboarding />);
    expect(waiting).toContain("Arnold wird geladen");
    expect(waiting).not.toContain("konnte nicht geladen werden");
    host.info = {
      isPending: false,
      output: null,
      responseMetadata: { arnold: { code: "STORAGE_UNAVAILABLE" } },
    };
    const failed = renderToStaticMarkup(<Onboarding />);
    expect(failed).toContain("konnte nicht geladen werden");
    expect(failed).toContain("Erneut laden");
  });
});

describe("the wheel (B6)", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const ROW = 36;
  /** An element that reports its own corrections as scroll events, too. */
  const wheel = (start: number) => {
    const picked: number[] = [];
    const sync = wheelSync((i) => picked.push(i));
    let top = 0;
    const el = {
      get scrollTop() {
        return top;
      },
      set scrollTop(v: number) {
        top = v;
        queueMicrotask(() => sync.scrolled());
      },
    };
    sync.attach(el);
    sync.show(start);
    return {
      sync,
      picked,
      row: () => top / ROW,
      drift: (i: number) => {
        top = i * ROW;
      },
      scrollTo: (i: number) => {
        top = i * ROW;
        sync.scrolled();
      },
    };
  };

  it("follows a value the app changed", async () => {
    const w = wheel(8);
    expect(w.row()).toBe(8);
    w.sync.show(10);
    await vi.runAllTimersAsync();
    expect(w.row()).toBe(10);
    // Its own correction is no choice of the user's.
    expect(w.picked).toEqual([]);
  });

  it("keeps the row in the middle when two rows pass before a render", async () => {
    const w = wheel(14);
    // Down to 15 and back to 14, the renders come only afterwards.
    w.scrollTo(15);
    w.scrollTo(14);
    expect(w.picked).toEqual([15, 14]);
    w.sync.show(15);
    w.sync.show(14);
    await vi.runAllTimersAsync();
    expect(w.row()).toBe(14);
    expect(w.picked.at(-1)).toBe(14);
  });

  it("is never put back after the user's scrolling, the row counts", async () => {
    const w = wheel(10);
    w.scrollTo(8);
    // A value from elsewhere arrives while the wheel still moves.
    w.sync.show(12);
    await vi.runAllTimersAsync();
    expect(w.row()).toBe(8);
    expect(w.picked.at(-1)).toBe(8);
  });

  it("notices a last movement that came without a scroll event", async () => {
    const w = wheel(10);
    w.scrollTo(11);
    w.sync.show(11);
    w.drift(10);
    await vi.advanceTimersByTimeAsync(WHEEL_REST_MS);
    expect(w.picked.at(-1)).toBe(10);
  });

  it("never moves under the user's scrolling or finger", async () => {
    const w = wheel(5);
    w.scrollTo(6);
    w.scrollTo(7);
    // A render with the value of the row before arrives late.
    w.sync.show(6);
    expect(w.row()).toBe(7);
    w.sync.hold(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(w.row()).toBe(7);
    w.sync.show(7);
    w.sync.hold(false);
    await vi.runAllTimersAsync();
    expect(w.row()).toBe(7);
  });

  it("stands at the neighbour of a value that is not listed", () => {
    expect(wheelIndexOf([5, 10, 15], 15)).toBe(2);
    expect(wheelIndexOf([5, 10, 15], 11)).toBe(1);
  });
});

describe("the step to the next question (B9)", () => {
  it("swallows a second tap for a moment, never the keyboard", () => {
    let now = 1000;
    const lock = stepLock(() => now);
    expect(lock.swallows({ detail: 1 })).toBe(false);
    lock.moved();
    now += 150;
    expect(lock.swallows({ detail: 2 })).toBe(true);
    expect(lock.swallows({ detail: 0 })).toBe(false);
    now += STEP_LOCK_MS;
    expect(lock.swallows({ detail: 1 })).toBe(false);
  });

  it("stores a question passed over, so it does not come back", () => {
    const before = emptyProfile() as never;
    const patch = patchOf(before, { skipped: ["strength:protect"] })!;
    const stored = {
      ...(before as object),
      ...mergeProfile(before, patch),
    } as never;
    expect(cardProfileOf(stored).skipped).toEqual(["strength:protect"]);
    const profile = { ...EMPTY, strength: true };
    const page = (skipped?: string[]) =>
      renderToStaticMarkup(
        <ProfileStep
          view={viewOf({
            profile: { ...profile, skipped },
            plan: null,
            confirmed: false,
            wearable: "open",
            done: false,
          })}
          busy={null}
          update={noop}
          bodyConsent={{ pending: false, error: null, onGrant: noop }}
          onCreate={noop}
          ui={{ openArea: "strength", followed: false, show: noop }}
        />,
      );
    expect(page()).not.toContain("Übersprungen");
    expect(page(["strength:protect"])).toContain("Übersprungen");
  });
});

describe("a goal added on the plan card (B3)", () => {
  it("offers it in the card, not in the chat, and lists what was named", async () => {
    const c = await proposedPlan(STRENGTH);
    const page = async () => {
      const state = await c.state();
      return renderToStaticMarkup(
        <PlanStep
          view={cardViewOf(state, "open", "2026-12-03")}
          state={state}
          reload={async () => {}}
          busy={null}
          update={noop}
          onConfirm={noop}
          onRebuild={noop}
          onBack={noop}
        />,
      );
    };
    // Also where Arnold has no goal to suggest.
    expect(await page()).toContain("Ziel hinzufügen");
    expect(await page()).not.toContain("im Chat: Schreib");
    const saved = await c.service.updateProfile({
      request_id: "ziel",
      profile: {
        training: {
          added_goals: [
            { kind: "exercise_load", exercise_id: "squat", target_value: 100 },
          ],
        },
      },
    });
    expect(saved.ok, JSON.stringify(saved.error)).toBe(true);
    expect(await page()).toContain("Kniebeuge: 100 kg");
  });

  it("offers the plan's exercises first and every other one in the search", async () => {
    const c = await proposedPlan(STRENGTH);
    const sessions = proposalSessionsOf(await c.state());
    const { inPlan, all } = goalExercises(sessions.values());
    const planned = [...sessions.values()].flatMap((s) =>
      s.rows.filter((r) => !r.hold).map((r) => r.exerciseId),
    );
    expect(new Set(inPlan.map((e) => e.exercise_id))).toEqual(new Set(planned));
    const find = (id: string) => all.find((e) => e.exercise_id === id);
    expect(find("squat")?.weighted).toBe(true);
    expect(find("push-up")?.weighted).toBe(false);
    // Seconds are no goal Arnold knows.
    expect(find("side-plank")).toBeUndefined();
  });

  it("turns the form into a goal the server takes", () => {
    const kg = addedGoalOf({ choice: "squat", unit: "kg", target: "102,5" });
    expect(kg).toEqual({
      ok: true,
      goal: {
        kind: "exercise_load",
        exercise_id: "squat",
        target_value: 102.5,
      },
    });
    const run = addedGoalOf({
      choice: "running",
      unit: "5 km",
      target: "25:00",
    });
    expect(run).toEqual({
      ok: true,
      goal: {
        kind: "run_time_for_distance",
        run_distance_m: 5000,
        target_value: 1500,
      },
    });
    for (const built of [kg, run])
      if (built.ok) AddedGoalSchema.parse(built.goal);
    expect(
      addedGoalOf({ choice: "body_weight", unit: "kg", target: "viel" }).ok,
    ).toBe(false);
  });

  it("replaces a goal for the same thing", () => {
    const squat = (kg: number) => ({
      kind: "exercise_load" as const,
      exercise_id: "squat",
      target_value: kg,
    });
    const weight = { kind: "body_weight" as const, target_value: 80 };
    expect(withAddedGoal([squat(100), weight], squat(110))).toEqual([
      weight,
      squat(110),
    ]);
  });

  it("names every kind of goal in words", () => {
    expect(
      addedGoalText({
        kind: "run_time_for_distance",
        run_distance_m: 5000,
        target_value: 1500,
      }),
    ).toBe("5 km in 25:00");
    expect(addedGoalText({ kind: "body_weight", target_value: 78.5 })).toBe(
      "Körpergewicht: 78,5 kg",
    );
  });
});

describe("answers kept after a no (B7)", () => {
  it("says so, offers the way back and reports it", () => {
    const notice = (restored: boolean) =>
      renderToStaticMarkup(
        <AnswersKeptNotice restored={restored} busy={false} onRestore={noop} />,
      );
    expect(notice(false)).toContain("bleiben gespeichert");
    expect(notice(false)).toContain("Trainingsangaben zurücksetzen");
    // Says exactly what goes back and what stays.
    expect(notice(false)).toContain("Gewicht, Größe, Alter");
    expect(notice(true)).toContain("zurückgesetzt");
    expect(notice(true)).not.toContain("<button");
  });
});
