/**
 * The taps of the setup card on their way to Arnold (tester finding "clicks
 * need a second click"): no tap is lost or taken back by an answer that was
 * on its way, whatever the order and speed. The store here is the server's
 * own merge (`mergeProfile`); every answer waits until the test lets it go.
 */
import { describe, expect, it, vi } from "vitest";
import type { OnboardingProfile } from "../src/shared/onboarding-contract";
import { mergeProfile } from "../src/shared/onboarding-profile";
import { ArnoldCallError, HostCallError } from "../src/views/arnold-client";
import { cardProfileOf, type CardProfile } from "../src/views/model/onboarding";
import { addTaps, tapSaves, type Taps } from "../src/views/model/setup-taps";
import { onceMore } from "../src/views/onboarding/use-setup";

const EMPTY = {
  path: "arnold_plan",
  person: {},
  training: {
    primary_goal: null,
    experience: null,
    days_per_week: null,
    session_minutes: null,
    environment: null,
  },
  revision: 0,
  updated_at_utc: null,
} as OnboardingProfile;

/** The card and a slow Arnold: `answer()` lets the oldest open save through. */
function card(start: OnboardingProfile = EMPTY) {
  let server = start;
  let known = start;
  let local: Taps = {};
  const open: (() => void)[] = [];
  const refuse = { next: false };
  const errors: unknown[] = [];
  const taps = tapSaves({
    stored: () => known,
    read: async () => {
      known = server;
    },
    save: async (patch) => {
      await new Promise<void>((resolve) => open.push(resolve));
      if (refuse.next) {
        refuse.next = false;
        throw new Error("refused");
      }
      server = {
        ...mergeProfile(server, patch),
        revision: server.revision + 1,
        updated_at_utc: null,
      } as OnboardingProfile;
      known = server;
    },
    show: (next) => {
      local = next;
    },
    saved: () => undefined,
    failed: (e) => errors.push(e),
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve));
  return {
    tap: taps.add,
    flush: taps.flush,
    refuse,
    errors,
    /** Sends what waits and gets as far as the open call. */
    send: async () => {
      void taps.flush();
      await settle();
    },
    answer: async () => {
      open.shift()?.();
      await settle();
    },
    idle: async () => {
      for (let n = 0; n < 10; n++) {
        open.shift()?.();
        await settle();
      }
    },
    shown: (): CardProfile => ({ ...cardProfileOf(known), ...local }),
    server: () => cardProfileOf(server),
  };
}

describe("setup taps", () => {
  it("the days in total never tick strength by themselves", async () => {
    const c = card();
    c.tap({ days: 5 });
    await c.send();
    await c.answer();
    expect(c.server().days).toBe(5);
    expect(c.shown()).toMatchObject({ days: 5, strength: false, run: false });
    // Running alone stays running alone.
    c.tap({ run: true });
    await c.send();
    await c.answer();
    expect(c.server()).toMatchObject({ days: 5, strength: false, run: true });
  });

  it("an answer never takes back a tap made while it was on its way", async () => {
    const c = card();
    c.tap({ strength: true });
    await c.send();
    c.tap({ goals: ["muscle_gain"] });
    c.tap({ run: true });
    expect(c.shown()).toMatchObject({ strength: true, run: true });
    await c.answer();
    expect(c.shown()).toMatchObject({
      strength: true,
      run: true,
      goals: ["muscle_gain"],
    });
    await c.send();
    // A tap back while the save that ticked it is under way.
    c.tap({ run: false });
    await c.answer();
    expect(c.server().run).toBe(true);
    expect(c.shown().run).toBe(false);
    await c.send();
    await c.idle();
    expect(c.server()).toMatchObject({ strength: true, run: false });
    expect(c.shown()).toMatchObject({ strength: true, run: false });
  });

  it("the later of weekdays and days in total wins, in one burst too", async () => {
    for (const pause of [false, true]) {
      const c = card();
      c.tap({ strength: true });
      c.tap({ trainingDays: ["mon", "wed", "fri"] });
      if (pause) {
        await c.send();
        await c.idle();
      }
      c.tap({ days: 5 });
      expect(c.shown().days).toBe(5);
      await c.send();
      await c.idle();
      expect(c.server().days, `pause ${pause}`).toBe(5);
      expect(c.shown().days).toBe(5);
    }
  });

  it("weekdays say the days in total, and an earlier count no longer holds", async () => {
    const c = card();
    c.tap({ days: 5 });
    c.tap({ strength: true });
    await c.send();
    await c.idle();
    c.tap({ trainingDays: ["mon", "wed", "fri"] });
    await c.send();
    await c.idle();
    // 23.12.2026: the total is asked once; with weekdays it follows them.
    expect(c.shown().days).toBe(3);
    c.tap({ run: true });
    await c.send();
    await c.idle();
    expect(c.server()).toMatchObject({
      days: 3,
      trainingDays: ["mon", "wed", "fri"],
      run: true,
    });
    // The run days join: a run on a strength day takes no day of its own.
    c.tap({ runDays: ["wed", "sat"] });
    await c.send();
    await c.idle();
    expect(c.server().days).toBe(4);
  });

  it("a failed save gives up its own taps, not the later ones", async () => {
    const c = card();
    c.tap({ strength: true });
    await c.send();
    await c.idle();
    c.refuse.next = true;
    c.tap({ minutes: 60 });
    await c.send();
    c.tap({ places: ["gym"] });
    await c.answer();
    expect(c.errors).toHaveLength(1);
    expect(c.shown().minutes).toBeUndefined();
    expect(c.shown().places).toEqual(["gym"]);
    await c.send();
    await c.idle();
    expect(c.server().places).toEqual(["gym"]);
  });

  it("keeps the last area unticked until another one is chosen", async () => {
    const c = card();
    c.tap({ strength: true });
    await c.send();
    await c.idle();
    c.tap({ strength: false });
    await c.send();
    await c.idle();
    expect(c.shown().strength).toBe(false);
    c.tap({ run: true });
    await c.send();
    await c.idle();
    expect(c.server()).toMatchObject({ strength: false, run: true });
  });

  it("merges a burst, the later tap on top", () => {
    const first = addTaps([], { minutes: 30 });
    expect(addTaps(first, { minutes: 60, job: "sitting" } as Taps)).toEqual([
      { minutes: 60, job: "sitting" },
    ]);
  });

  it("sends a save the host lost once more, a refusal of Arnold's not", async () => {
    const lost = new HostCallError("t", "connection", null);
    const call = vi.fn().mockRejectedValueOnce(lost).mockResolvedValueOnce(1);
    await expect(onceMore(call)).resolves.toBe(1);
    expect(call).toHaveBeenCalledTimes(2);
    const refused = vi
      .fn()
      .mockRejectedValue(new ArnoldCallError("t", "VALIDATION_ERROR", "Nein."));
    await expect(onceMore(refused)).rejects.toThrow("Nein.");
    expect(refused).toHaveBeenCalledTimes(1);
  });
});
