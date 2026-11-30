/**
 * The waiting card (OBP-008): when ChatGPT's start is taken over, and when
 * the card says that something takes long. Time with fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import {
  buildHintOf,
  signalsBuildStart,
  type BuildHint,
} from "../src/views/model/onboarding";
import {
  BUILD_HINT_MS,
  BUILD_SLOW_MS,
  buildClock,
} from "../src/views/onboarding/use-setup";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** The card's wait: the hint it shows while the clock runs. */
function wait(started: () => boolean) {
  let hint: () => BuildHint = () => null;
  const begin = () => {
    hint = () => buildHintOf(started(), 0);
    return buildClock((waited) => {
      hint = () => buildHintOf(started(), waited);
    });
  };
  let stop = begin();
  return {
    hint: () => hint(),
    askAgain: () => {
      stop();
      stop = begin();
    },
  };
}

describe("the waiting card's clock", () => {
  it("says after 20 s that ChatGPT has not started", () => {
    expect([BUILD_HINT_MS, BUILD_SLOW_MS]).toEqual([20_000, 75_000]);
    const card = wait(() => false);
    vi.advanceTimersByTime(19_999);
    expect(card.hint()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(card.hint()).toBe("not_started");
    vi.advanceTimersByTime(60_000);
    expect(card.hint()).toBe("not_started");
  });

  it("waits 75 s once ChatGPT has started", () => {
    let started = false;
    const card = wait(() => started);
    vi.advanceTimersByTime(25_000);
    expect(card.hint()).toBe("not_started");
    // The sign arrives late: the hint goes, the start of the wait stays.
    started = true;
    expect(card.hint()).toBeNull();
    vi.advanceTimersByTime(49_999);
    expect(card.hint()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(card.hint()).toBe("slow");
  });

  it("starts anew when asked again", () => {
    const card = wait(() => false);
    vi.advanceTimersByTime(30_000);
    card.askAgain();
    expect(card.hint()).toBeNull();
    vi.advanceTimersByTime(19_999);
    expect(card.hint()).toBeNull();
    vi.advanceTimersByTime(1);
    expect(card.hint()).toBe("not_started");
    expect(vi.getTimerCount()).toBe(1);
  });
});

describe("ChatGPT's start in a read made while waiting", () => {
  const state = (
    revision: number,
    started = false,
    status = "WAITING_FOR_PLAN_PROPOSAL",
  ) =>
    ({
      session: { status, revision },
      ...(started ? { plan_build_started: true } : {}),
    }) as unknown as OnboardingState;

  it("is taken over once", () => {
    expect(signalsBuildStart(state(3), state(3, true))).toBe(true);
    expect(signalsBuildStart(state(3, true), state(3, true))).toBe(false);
    expect(signalsBuildStart(state(3), state(3))).toBe(false);
  });

  it("ignores an older read and a card that is not waiting", () => {
    expect(signalsBuildStart(state(5), state(3, true))).toBe(false);
    expect(
      signalsBuildStart(state(3, false, "REVIEWING_PLAN"), state(3, true)),
    ).toBe(false);
  });
});
