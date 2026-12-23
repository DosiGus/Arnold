import type {
  OnboardingProfile,
  OnboardingProfilePatch,
} from "../../shared/onboarding-contract.js";
import type { Profile } from "../demo/model.js";
import {
  buildsOnStored,
  cardProfileOf,
  hasArea,
  patchOf,
  type CardProfile,
} from "./onboarding.js";

export type Taps = Partial<CardProfile>;

const AREAS = ["strength", "run", "mobility", "morning"] as const;

const areaTaps = (taps: Taps): Partial<Profile> =>
  Object.fromEntries(
    AREAS.filter((a) => taps[a] !== undefined).map((a) => [a, taps[a]]),
  );

/**
 * Puts a tap behind the ones waiting. Taps of one burst share one save, the
 * later one wins. The days in total after weekdays start a save of their own:
 * with strength alone the server reads weekdays as the total, so in one patch
 * the weekdays would win over the later tap.
 */
export function addTaps(waiting: readonly Taps[], change: Taps): Taps[] {
  const last = waiting.at(-1);
  if (!last) return [{ ...change }];
  if (last.trainingDays !== undefined && change.days !== undefined)
    return [...waiting, { ...change }];
  return [...waiting.slice(0, -1), { ...last, ...change }];
}

/**
 * The setup card's taps on their way to Arnold. What is shown is the stored
 * profile with every tap on top that is not stored yet (`show`); saves run
 * one after another in the order of the taps, and an answer takes only the
 * taps it stored, never one made meanwhile. A failed save gives its own taps
 * up (`failed` says so), not the later ones.
 */
export function tapSaves(io: {
  /** The stored profile as the card knows it now. */
  stored: () => OnboardingProfile;
  /** Reads the stored state again and takes it over. */
  read: () => Promise<void>;
  /** Stores one patch and takes the answer over. */
  save: (patch: OnboardingProfilePatch) => Promise<void>;
  show: (taps: Taps) => void;
  saved: () => void;
  failed: (e: unknown) => void;
}) {
  let waiting: Taps[] = [];
  let sending: Taps = {};
  let queue: Promise<boolean> = Promise.resolve(true);
  // The days in total as the user last tapped them. With strength alone the
  // server sets the total to the number of weekdays; once running joins, the
  // total is the user's own answer again.
  let toldDays: number | undefined;

  const show = () => io.show(Object.assign({}, sending, ...waiting) as Taps);

  const withToldDays = (taps: Taps, stored: CardProfile): Taps => {
    const next = { ...stored, ...taps };
    const joined =
      next.strength && next.run && !(stored.strength && stored.run);
    return joined && toldDays !== undefined && taps.days === undefined
      ? { ...taps, days: toldDays }
      : taps;
  };

  const sendOne = async (): Promise<boolean> => {
    const [taps, ...rest] = waiting;
    if (!taps) return true;
    waiting = rest;
    sending = taps;
    const before = cardProfileOf(io.stored());
    // With every area unticked there is nothing to store yet: keep those
    // taps, so the next tick starts from what the card shows.
    const kept = hasArea({ ...before, ...taps }) ? {} : areaTaps(taps);
    try {
      // A failed read saves nothing, like a failed save.
      if (buildsOnStored(taps)) await io.read();
      const stored = io.stored();
      const patch = patchOf(stored, withToldDays(taps, cardProfileOf(stored)));
      if (!patch) return true;
      await io.save(patch);
      io.saved();
      return true;
    } catch (e) {
      io.failed(e);
      return false;
    } finally {
      sending = {};
      if (Object.keys(kept).length)
        waiting = waiting.length
          ? [{ ...kept, ...waiting[0] }, ...waiting.slice(1)]
          : [kept];
      show();
    }
  };

  const sendAll = async () => {
    let ok = true;
    // Only what waits now: later bursts come with their own flush.
    for (let due = waiting.length; due > 0; due--) ok = (await sendOne()) && ok;
    return ok;
  };

  return {
    /** A tap: shown at once, sent with the next `flush`. */
    add(change: Taps) {
      if (change.days !== undefined) toldDays = change.days;
      // Weekdays say the total themselves: an earlier count no longer holds.
      else if (change.trainingDays?.length || change.runDays?.length)
        toldDays = undefined;
      waiting = addTaps(waiting, change);
      show();
    },
    /** Sends what waits, after the saves before it; false when one failed. */
    flush(): Promise<boolean> {
      queue = queue.then(sendAll, sendAll);
      return queue;
    },
  };
}
