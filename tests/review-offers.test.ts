import { describe, expect, test } from "vitest";
import { reviewOffersFor } from "../src/server/workout/review-offers";
import { withReview } from "../src/server/workout/recap";
import {
  ArnoldRecapSchema,
  ReviewOfferViewSchema,
} from "../src/shared/recap-contract";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";

const TODAY = "2026-10-14"; // day 43 after the activation: the conversation is due
const exercise = (id: string) => ({
  exercise_id: id,
  status: "active",
  default_load_basis: "bodyweight_only",
});
const workout = (id: string, date: string) => ({
  workout_id: id,
  status: "completed",
  workout_date_local: date,
  timezone: "Europe/Berlin",
});
const sets = (workoutId: string, reps: number[]) =>
  reps.map((r, i) => ({
    set_id: `${workoutId}-${i}`,
    workout_id: workoutId,
    exercise_id: "push-up",
    status: "active",
    set_type: "working",
    reps: r,
    load_kg: null,
    rir: 2,
  }));

/** Push-ups with the top of the range (15) reached in the last two sessions. */
function dataset(topTwice = true): ArnoldDataset {
  return {
    exercises: ["push-up", "decline-push-up"].map(exercise),
    plans: [
      {
        plan_version_id: "pv",
        status: "active",
        // 23:30 UTC on 31 Aug is already 1 September in Berlin.
        activated_at_utc: "2026-08-31T23:30:00.000Z",
      },
    ],
    planItems: [
      {
        plan_item_id: "pi-1",
        plan_version_id: "pv",
        session_id: "s1",
        status: "active",
        exercise_id: "push-up",
        rep_min: 8,
        rep_max: 15,
      },
    ],
    workouts: [
      workout("w0", "2026-06-01"),
      workout("w1", "2026-10-05"),
      workout("w2", "2026-10-12"),
    ],
    sets: [
      ...sets("w1", [15, 15, 15]),
      ...sets("w2", topTwice ? [15, 15, 15] : [12, 11, 10]),
    ],
  } as unknown as ArnoldDataset;
}

const ids = (offers: Array<{ offer_id: string }>) =>
  offers.map((o) => o.offer_id);

describe("reviewOffersFor", () => {
  test("offers the next ladder step with the data of the existing swap edit", async () => {
    const offers = await reviewOffersFor(dataset(), TODAY, undefined);
    const step = offers.find((o) => o.kind === "ladder_step");
    expect(step).toMatchObject({
      exercise_id: "push-up",
      swap: {
        plan_item_id: "pi-1",
        from_exercise_id: "push-up",
        to_exercise_id: "decline-push-up",
      },
    });
    for (const o of offers) expect(ReviewOfferViewSchema.parse(o)).toEqual(o);
  });
  test("no ladder offer when the top was not reached twice", async () => {
    const offers = await reviewOffersFor(dataset(false), TODAY, undefined);
    expect(offers.some((o) => o.kind === "ladder_step")).toBe(false);
  });
  test("the cadence day comes from the local calendar, not from UTC", async () => {
    const day41 = await reviewOffersFor(dataset(), "2026-10-12", undefined);
    expect(day41.some((o) => o.kind === "plan_review")).toBe(false);
    const day42 = await reviewOffersFor(dataset(), "2026-10-13", undefined);
    expect(day42.find((o) => o.kind === "plan_review")?.offer_id).toBe(
      "2026-10-13:cadence-plan_review:move",
    );
  });
  test("a declined offer is not made again; the conversation pauses 4 weeks", async () => {
    const all = await reviewOffersFor(dataset(), TODAY, undefined);
    const declined = new Set(ids(all));
    const none = await reviewOffersFor(
      dataset(),
      TODAY,
      undefined,
      async (id) => declined.has(id),
    );
    expect(none).toEqual([]);
    // Declined in the cycle of day 42: still paused two weeks later.
    const pausedId = "2026-10-13:cadence-plan_review:move";
    const later = await reviewOffersFor(
      dataset(),
      "2026-10-27",
      undefined,
      async (id) => id === pausedId,
    );
    expect(later.some((o) => o.kind === "plan_review")).toBe(false);
  });
  test("never an error outwards: a failing receipt read or bad data gives no offers", async () => {
    const failing = async () => {
      throw new Error("down");
    };
    expect(await reviewOffersFor(dataset(), TODAY, undefined, failing)).toEqual(
      [],
    );
    expect(
      await reviewOffersFor({} as unknown as ArnoldDataset, TODAY, undefined),
    ).toEqual([]);
  });
});

describe("withReview carries review_offers", () => {
  const view = (recap: unknown) =>
    ({ state: "ready", recap }) as unknown as ArnoldDashboardView;

  test("route v2 adds them to the overview and the strength recap, reading changes nothing", async () => {
    const data = dataset();
    const before = JSON.stringify(data);
    const out = await withReview(
      data,
      view({ kind: "strength", workout_id: "w2" }),
      TODAY,
      undefined,
      "v2",
    );
    expect(out.review_offers?.map((o) => o.kind)).toEqual(
      expect.arrayContaining(["ladder_step", "plan_review"]),
    );
    expect(out.recap?.review_offers).toEqual(out.review_offers);
    expect(JSON.stringify(data)).toBe(before);
    const run = await withReview(
      data,
      view({ kind: "run", workout_id: "r" }),
      TODAY,
      undefined,
      "v2",
    );
    expect(run.recap?.review_offers).toBeUndefined();
  });
  test("route v1 leaves the view as it is", async () => {
    const v = view(null);
    expect(await withReview(dataset(), v, TODAY, undefined, "v1")).toBe(v);
  });
  test("the declined checker reaches the offers", async () => {
    const out = await withReview(
      dataset(),
      view(null),
      TODAY,
      undefined,
      "v2",
      async () => true,
    );
    expect(out.review_offers).toBeUndefined();
  });
  test("the recap schema accepts the field and stays additive", () => {
    const base = {
      workout_id: "w",
      date: TODAY,
      title: "t",
      from_watch: false,
      exercise_count: 0,
      working_set_count: 0,
      records: [],
      week_goal: null,
      suggestion: null,
      next_session_id: null,
    };
    expect(ArnoldRecapSchema.safeParse(base).success).toBe(true);
    expect(
      ArnoldRecapSchema.safeParse({
        ...base,
        review_offers: [
          { kind: "plan_review", offer_id: "x", message_de: "Hallo" },
        ],
      }).success,
    ).toBe(true);
  });
});
