/**
 * "Aktuelle Leistung" on the setup card (29.11.2026): named weights for
 * squat, deadlift, bench and overhead press, pull-ups, and a recent run time.
 * Card taps → service → card, the brief line, the start weights and the
 * paces. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { estimateStartLoad } from "../src/analytics/start-load";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import {
  KnownLoadsSchema,
  KnownPullUpSchema,
  OnboardingProfilePatchSchema,
  type OnboardingProfile,
} from "../src/shared/onboarding-contract";
import { currentStrengthText } from "../src/shared/onboarding-profile";
import {
  cardProfileOf,
  formatRunTime,
  parseRunTime,
  patchOf,
  runPacesText,
  runRefDate,
  runRefWhenOf,
} from "../src/views/model/onboarding";
import type { Profile } from "../src/views/demo/model";

const rid = () => randomUUID();

async function setup() {
  const { onboarding } = createFixtureOnboarding();
  const started = await onboarding.startOnboarding({ request_id: rid() });
  let state = started.state!;
  const tap = async (change: Partial<Profile>) => {
    const profile = patchOf(state.session.profile, change);
    expect(profile).not.toBeNull();
    const res = await onboarding.updateProfile({ request_id: rid(), profile });
    expect(res.ok, res.error?.message).toBe(true);
    state = res.state!;
    return state.session.profile;
  };
  return { tap, profile: () => state.session.profile };
}

describe("current performance: card → service → card", () => {
  it("stores the card's lifts and keeps weights named in chat", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan" });
    let p = await tap({
      lifts: { squat: { kg: 100, reps: 5 }, deadlift: { kg: 140, reps: 3 } },
    });
    expect(p.training.known_loads).toEqual({
      squat: { kg: 100, reps: 5 },
      deadlift: { kg: 140, reps: 3 },
    });
    expect(cardProfileOf(p).lifts).toEqual({
      squat: { kg: 100, reps: 5 },
      deadlift: { kg: 140, reps: 3 },
    });
    p = await tap({ lifts: { squat: { kg: 100, reps: 5 } } });
    expect(p.training.known_loads).toEqual({ squat: { kg: 100, reps: 5 } });
    p = await tap({ lifts: {} });
    expect(p.training.known_loads).toBeUndefined();
  });

  it("keeps a chat weight for another lift when the card changes its own", async () => {
    const { tap, profile } = await setup();
    await tap({ path: "arnold_plan" });
    const chat = {
      ...profile(),
      training: {
        ...profile().training,
        known_loads: { "lat-pulldown": { kg: 60, reps: 10 } },
      },
    } as OnboardingProfile;
    const patch = patchOf(chat, { lifts: { squat: { kg: 90, reps: 8 } } });
    expect(patch?.training?.known_loads).toEqual({
      "lat-pulldown": { kg: 60, reps: 10 },
      squat: { kg: 90, reps: 8 },
    });
  });

  it("stores pull-ups apart, bodyweight as 0 kg extra, and clears them", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan" });
    let p = await tap({ pullUp: { kg: 0, reps: 8 } });
    expect(p.training.known_pull_up).toEqual({ added_kg: 0, reps: 8 });
    expect(cardProfileOf(p).pullUp).toEqual({ kg: 0, reps: 8 });
    p = await tap({ pullUp: undefined });
    expect(p.training.known_pull_up).toBeUndefined();
    expect(KnownPullUpSchema.safeParse({ added_kg: 0, reps: 0 }).success).toBe(
      false,
    );
  });

  it("stores a run time as the user's reference and keeps the run answers", async () => {
    const { tap } = await setup();
    await tap({ path: "arnold_plan" });
    await tap({ run: true, runGoals: ["faster"] });
    const p = await tap({
      runRef: { distance_m: 10000, time_s: 3150, date: "2026-11-01" },
    });
    expect(p.training.run?.aims).toEqual(["faster"]);
    expect(p.training.run?.reference).toEqual({
      distance_m: 10000,
      time_s: 3150,
      date: "2026-11-01",
      source: "user",
    });
    expect(cardProfileOf(p).runRef).toEqual({
      distance_m: 10000,
      time_s: 3150,
      date: "2026-11-01",
    });
    const cleared = await tap({ runRef: undefined });
    expect(cleared.training.run?.reference).toBeUndefined();
    expect(cleared.training.run?.aims).toEqual(["faster"]);
  });
});

describe("run time helpers", () => {
  it("reads and writes mm:ss and h:mm:ss", () => {
    expect(parseRunTime("52:30")).toBe(3150);
    expect(parseRunTime("1:55:00")).toBe(6900);
    expect(parseRunTime("52:75")).toBeNull();
    expect(parseRunTime("52")).toBeNull();
    expect(parseRunTime("abc")).toBeNull();
    expect(formatRunTime(3150)).toBe("52:30");
    expect(formatRunTime(6900)).toBe("1:55:00");
  });

  it("maps the 'wann' buckets to a day and back", () => {
    const today = "2026-11-29";
    for (const when of ["month", "quarter", "older"] as const)
      expect(runRefWhenOf(runRefDate(when, today), today)).toBe(when);
  });

  it("shows paces from Arnold's VDOT only for a valid, recent reference", () => {
    const today = "2026-11-29";
    const recent = { distance_m: 10000, time_s: 3150, date: "2026-11-01" };
    expect(runPacesText(recent, today)).toMatch(/^Locker \d:\d\d–\d:\d\d \/km/);
    expect(
      runPacesText({ ...recent, date: runRefDate("older", today) }, today),
    ).toBeNull();
    expect(
      runPacesText(
        { distance_m: 42195, time_s: 14400, date: "2026-11-01" },
        today,
      ),
    ).toBeNull();
  });
});

describe("what the plan gets from it", () => {
  it("names the lifts and pull-ups in one brief line", () => {
    expect(
      currentStrengthText({
        known_loads: { squat: { kg: 100, reps: 5 }, "bench-press": 60 },
        known_pull_up: { added_kg: 7.5, reps: 6 },
      } as OnboardingProfile["training"]),
    ).toBe(
      "Bankdrücken 60 kg × 9, Kniebeugen 100 kg × 5, Klimmzug +7,5 kg × 6",
    );
    expect(
      currentStrengthText({
        known_pull_up: { added_kg: 0, reps: 10 },
      } as OnboardingProfile["training"]),
    ).toBe("Klimmzug mit Körpergewicht × 10");
    expect(currentStrengthText({} as OnboardingProfile["training"])).toBeNull();
  });

  it("a named deadlift sets the deadlift and, without a squat, the legs", () => {
    const known = { deadlift: { kg: 140, reps: 3 } };
    const deadlift = estimateStartLoad({
      exercise_id: "deadlift",
      reps: 5,
      sex: "male",
      body_weight_kg: 80,
      known,
    });
    // 140 × 3 is about 159 kg for 1 rep; for 5 reps, a bit lighter, rounded.
    expect(deadlift).toBeGreaterThan(115);
    expect(deadlift).toBeLessThan(135);
    expect(
      estimateStartLoad({ exercise_id: "squat", reps: 5, known }),
    ).not.toBeNull();
    // A named squat still decides the squat.
    const both = { ...known, squat: { kg: 60, reps: 5 } };
    expect(
      estimateStartLoad({ exercise_id: "squat", reps: 5, known: both }),
    ).toBe(
      estimateStartLoad({
        exercise_id: "squat",
        reps: 5,
        known: { squat: { kg: 60, reps: 5 } },
      }),
    );
  });
});

describe("absurd known weights (stress test)", () => {
  it("are refused on entry, while a stored one still reads", () => {
    const patch = (kg: number) =>
      OnboardingProfilePatchSchema.safeParse({
        training: { known_loads: { "bench-press": { kg, reps: 5 } } },
      }).success;
    expect(patch(200)).toBe(true);
    expect(patch(300)).toBe(false);
    expect(
      KnownLoadsSchema.safeParse({ "bench-press": { kg: 300, reps: 5 } })
        .success,
    ).toBe(true);
  });
});
