/**
 * Stress test finding 8: pull-ups 4 × 10–16 at a stated maximum of 11 cannot
 * be done. The proposal's repetitions are capped at the user's own figure.
 * Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import { cappedPullUpReps } from "../src/analytics/start-load";
import { withStartLoads } from "../src/server/onboarding/start-loads";
import type { OnboardingProfile } from "../src/shared/onboarding-contract";

const profile = {
  person: {},
  training: {
    experience: "intermediate",
    known_pull_up: { added_kg: 0, reps: 11 },
  },
} as unknown as OnboardingProfile;

const planned = (exercise_id: string) => ({
  exercise_id,
  target_sets: 4,
  rep_min: 10,
  rep_max: 16,
  target_rir: 2,
});

describe("pull-up repetitions against the named maximum", () => {
  it("caps a proposal at the maximum less the reps in reserve", () => {
    const [session] = withStartLoads(
      [
        {
          session_name: "Ziehen",
          exercises: [planned("pull-up"), planned("lat-pulldown")],
        },
      ],
      profile,
      [],
    );
    expect(session!.exercises[0]).toMatchObject({ rep_min: 5, rep_max: 9 });
    // Only pull-ups follow the pull-up figure.
    expect(session!.exercises[1]).toMatchObject({ rep_min: 10, rep_max: 16 });
  });

  it("leaves a range that fits, and says nothing without a usable figure", () => {
    const fits = { exercise_id: "chin-up", rep_min: 5, rep_max: 8 };
    expect(cappedPullUpReps(fits, { added_kg: 0, reps: 11 })).toBeNull();
    expect(cappedPullUpReps(planned("pull-up"), null)).toBeNull();
    // With added weight the bodyweight maximum is not known.
    expect(
      cappedPullUpReps(planned("pull-up"), { added_kg: 10, reps: 5 }),
    ).toBeNull();
  });

  it("never goes below one repetition", () => {
    expect(
      cappedPullUpReps(planned("pull-up"), { added_kg: 0, reps: 2 }),
    ).toEqual({ rep_min: 1, rep_max: 1 });
  });
});
