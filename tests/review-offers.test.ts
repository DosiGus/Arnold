import { describe, expect, test } from "vitest";
import { scaffoldOf } from "./analytics-plan-rules-fixtures";
import { reviewOffersFor } from "../src/server/workout/review-offers";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { CATALOG, p0 } from "./analytics-week-planner-fixtures";
import { addDays } from "../src/analytics/period";
import { withReview } from "../src/server/workout/recap";
import {
  ArnoldRecapSchema,
  ReviewOfferViewSchema,
} from "../src/shared/recap-contract";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";

const TODAY = "2026-10-14"; // day 43 after the activation: the conversation is due
const NAMES: Record<string, string> = {
  "push-up": "Liegestütz",
  "decline-push-up": "Liegestütz mit erhöhten Füßen",
};
const exercise = (id: string) => ({
  exercise_id: id,
  name_de: NAMES[id],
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
  test("names the exercise and the next step", async () => {
    const step = (await reviewOffersFor(dataset(), TODAY, undefined)).find(
      (o) => o.kind === "ladder_step",
    );
    expect(step?.message_de).toBe(
      "Du hast „Liegestütz“ zweimal an der Obergrenze geschafft. Möchtest du auf „Liegestütz mit erhöhten Füßen“ wechseln?",
    );
  });
  test("an exercise on three days is one offer, and no plateau as well", async () => {
    const data = dataset();
    const three = {
      ...data,
      planItems: [1, 2, 3].map((n) => ({
        ...data.planItems[0]!,
        plan_item_id: `pi-${n}`,
        session_id: `s${n}`,
      })),
      // Weeks at the same best: a plateau, if it were not at the top.
      workouts: [
        "2026-08-10",
        "2026-08-24",
        "2026-09-07",
        "2026-09-14",
        "2026-09-21",
        "2026-09-28",
        "2026-10-05",
        "2026-10-12",
      ].map((date, i) => workout(`w${i}`, date)),
      sets: Array.from({ length: 8 }, (_, i) =>
        sets(`w${i}`, [15, 15, 15]),
      ).flat(),
    } as unknown as ArnoldDataset;
    const about = (await reviewOffersFor(three, TODAY, undefined)).filter(
      (o) => o.exercise_id === "push-up",
    );
    expect(about.map((o) => o.kind)).toEqual(["ladder_step"]);
  });
  test("a plateau names its exercise too", async () => {
    const data = dataset();
    const flat = {
      ...data,
      workouts: [
        "2026-08-10",
        "2026-08-24",
        "2026-09-07",
        "2026-09-14",
        "2026-09-21",
        "2026-09-28",
        "2026-10-05",
        "2026-10-12",
      ].map((date, i) => workout(`w${i}`, date)),
      sets: Array.from({ length: 8 }, (_, i) =>
        sets(`w${i}`, [11, 10, 10]),
      ).flat(),
    } as unknown as ArnoldDataset;
    const plateau = (await reviewOffersFor(flat, TODAY, undefined)).filter(
      (o) => o.kind === "plateau",
    );
    expect(plateau).toHaveLength(1);
    expect(plateau[0]!.message_de).toContain("„Liegestütz“");
  });
  test("the next step is never harder than what the user avoids", async () => {
    const kindsFor = async (avoided_exercise_ids: string[]) => {
      const data = dataset();
      const built = buildStoredScaffold({
        profile: p0({ environment: "home", avoided_exercise_ids }),
        mode: "rebuild",
        catalog: CATALOG,
        plan_start_local: "2026-09-01",
        now: new Date("2026-09-01T08:00:00Z"),
      });
      if (built.status !== "ok") throw new Error(built.status);
      const names = new Map(CATALOG.map((e) => [e.exercise_id, e]));
      const store = {
        ...data,
        exercises: data.exercises.map((e) => ({
          ...e,
          ...names.get(e.exercise_id),
        })),
        plans: [{ ...data.plans[0], week_scaffold: built.scaffold }],
      } as unknown as ArnoldDataset;
      return (await reviewOffersFor(store, TODAY, undefined)).map(
        (o) => o.kind,
      );
    };
    expect(await kindsFor([])).toContain("ladder_step");
    expect(await kindsFor(["push-up"])).not.toContain("ladder_step");
    // Below the user's stage: only the avoided form itself is off.
    expect(await kindsFor(["wall-push-up"])).toContain("ladder_step");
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

const dayBefore = (n: number) =>
  new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000)
    .toISOString()
    .slice(0, 10);

describe("W6-10: step goal and fatigue note", () => {
  const steps = (value: number | null) => ({
    healthDays: async () => ({
      status: "consented" as const,
      days: Array.from({ length: 7 }, (_, i) => ({
        local_date: dayBefore(i + 1),
        steps: value,
      })),
    }),
  });
  const watch = (status: "balanced" | "low") => ({
    readinessData: async () => ({
      enabled: true,
      days: Array.from({ length: 14 }, (_, i) => ({
        local_date: dayBefore(i),
        hrv_status: status,
        hrv_last_night_ms: null,
        resting_hr_bpm: null,
        sleep_seconds: null,
      })),
    }),
  });
  const run = (source: object, declined?: (id: string) => Promise<boolean>) =>
    reviewOffersFor(dataset(), TODAY, source as never, declined);

  test("a step target from the 7-day mean, last in order, never a limit", async () => {
    const offers = await run(steps(6000) as never);
    const goal = offers.find((o) => o.kind === "step_goal");
    expect(goal).toMatchObject({ step_target: 7000 });
    expect(offers.at(-1)?.kind).toBe("step_goal");
    for (const o of offers) expect(ReviewOfferViewSchema.parse(o)).toEqual(o);
  });
  test("no step offer without all 7 days, without consent, or above the goal", async () => {
    expect((await run(steps(null))).some((o) => o.kind === "step_goal")).toBe(
      false,
    );
    expect(
      (await run({ healthDays: async () => ({ status: "no_consent" }) })).some(
        (o) => o.kind === "step_goal",
      ),
    ).toBe(false);
    expect((await run(steps(11000))).some((o) => o.kind === "step_goal")).toBe(
      false,
    );
  });
  test("a declined step goal is not offered again", async () => {
    const offers = await run(steps(6000));
    const id = offers.find((o) => o.kind === "step_goal")!.offer_id;
    const again = await run(steps(6000), async (x) => x === id);
    expect(again.some((o) => o.kind === "step_goal")).toBe(false);
  });
  test("L3 alone gives a note without a plan change, first in order", async () => {
    const offers = await run(watch("low"));
    expect(offers[0]).toMatchObject({ kind: "lighter_week", signal: "note" });
    expect(offers[0].swap).toBeUndefined();
  });
  test("a good watch week gives no fatigue offer", async () => {
    const offers = await run(watch("balanced"));
    expect(offers.some((o) => o.kind === "lighter_week")).toBe(false);
  });
  test("the note is shown again after a week (a new week key), a no pauses it", async () => {
    const first = (await run(watch("low")))[0];
    expect(
      (await run(watch("low"), async (id) => id === first.offer_id)).some(
        (o) => o.kind === "lighter_week",
      ),
    ).toBe(false);
    const nextWeek = await reviewOffersFor(
      dataset(),
      "2026-10-21",
      {
        readinessData: async () => ({
          enabled: true,
          days: Array.from({ length: 14 }, (_, i) => ({
            local_date: new Date(
              Date.parse("2026-10-21T00:00:00Z") - i * 86_400_000,
            )
              .toISOString()
              .slice(0, 10),
            hrv_status: "low" as const,
            hrv_last_night_ms: null,
            resting_hr_bpm: null,
            sleep_seconds: null,
          })),
        }),
      } as never,
      async (id) => id === first.offer_id,
    );
    expect(nextWeek.some((o) => o.kind === "lighter_week")).toBe(true);
  });
  test("a failing source gives no extra offer and no error", async () => {
    const boom = async () => {
      throw new Error("down");
    };
    const offers = await run({ healthDays: boom, readinessData: boom });
    expect(
      offers.some((o) => o.kind === "step_goal" || o.kind === "lighter_week"),
    ).toBe(false);
  });
  test("the number of offers stays at the maximum, fatigue before the rest", async () => {
    const offers = await run({ ...steps(6000), ...watch("low") });
    expect(offers.length).toBeLessThanOrEqual(5);
    expect(offers[0].kind).toBe("lighter_week");
  });
  test("reading changes nothing", async () => {
    const data = dataset();
    const before = JSON.stringify(data);
    await reviewOffersFor(data, TODAY, steps(6000) as never);
    expect(JSON.stringify(data)).toBe(before);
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
    );
    expect(run.recap?.review_offers).toBeUndefined();
  });
  test("the declined checker reaches the offers", async () => {
    const out = await withReview(
      dataset(),
      view(null),
      TODAY,
      undefined,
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

describe("areas spared today", () => {
  const swaps = async (
    data: ArnoldDataset,
    spared?: () => Promise<("wrist" | "knee")[] | null>,
  ) =>
    (await reviewOffersFor(data, TODAY, undefined, null, spared)).flatMap(
      (o) => (o.swap ? [o.swap.to_exercise_id] : []),
    );
  /** The plan was built while the wrist was spared for a while. */
  const builtSparing = () => {
    const data = dataset();
    const week_scaffold = scaffoldOf(p0({ protect_areas_temp: ["wrist"] }));
    return {
      ...data,
      plans: [{ ...data.plans[0]!, week_scaffold }],
    } as unknown as ArnoldDataset;
  };

  test("a step onto an area named after the setup is not offered", async () => {
    expect(await swaps(dataset(), async () => null)).toEqual([
      "decline-push-up",
    ]);
    expect(await swaps(dataset(), async () => ["knee"])).toEqual([
      "decline-push-up",
    ]);
    expect(await swaps(dataset(), async () => ["wrist"])).toEqual([]);
  });
  test("a lapsed one no longer blocks; unknown keeps the plan's own", async () => {
    expect(await swaps(builtSparing(), async () => null)).toEqual([]);
    expect(await swaps(builtSparing(), async () => [])).toEqual([
      "decline-push-up",
    ]);
  });
  test("unreadable: no other exercise is offered", async () => {
    const unreadable = async () => {
      throw new Error("down");
    };
    expect(await swaps(dataset(), unreadable)).toEqual([]);
  });
});

describe("one exercise on a heavy and a light day", () => {
  const DATES = [
    "2026-08-10",
    "2026-08-24",
    "2026-09-07",
    "2026-09-14",
    "2026-09-21",
    "2026-09-28",
    "2026-10-05",
    "2026-10-12",
  ];
  /** Monday 5–6, Thursday 12–15; the repetitions of each day, oldest first. */
  const twoDays = (heavy: number[], light: number[]) => {
    const data = dataset();
    const day = (id: string, reps: number[], shift: number) =>
      DATES.map((date, i) => ({
        w: workout(`${id}${i}`, addDays(date, shift)),
        s: sets(`${id}${i}`, [reps[i]!, reps[i]!, reps[i]!]).map((s) => ({
          ...s,
          plan_item_id: id,
        })),
      }));
    const all = [...day("heavy", heavy, -4), ...day("light", light, 0)];
    return {
      ...data,
      planItems: [
        { id: "heavy", lo: 5, hi: 6 },
        { id: "light", lo: 12, hi: 15 },
      ].map(({ id, lo, hi }) => ({
        ...data.planItems[0]!,
        plan_item_id: id,
        session_id: `s-${id}`,
        rep_min: lo,
        rep_max: hi,
      })),
      workouts: all.map((x) => x.w),
      sets: all.flatMap((x) => x.s),
    } as unknown as ArnoldDataset;
  };
  const about = async (data: ArnoldDataset) =>
    (await reviewOffersFor(data, TODAY, undefined)).filter(
      (o) => o.exercise_id === "push-up",
    );
  const same = (reps: number) => DATES.map(() => reps);

  test("light sets do not lift the heavy day: the step is for the light one", async () => {
    // Heavy: 5 of 6, never at the top. Light: at its top every time.
    const offers = await about(twoDays(same(5), same(15)));
    expect(offers).toHaveLength(1);
    expect(offers[0]).toMatchObject({
      kind: "ladder_step",
      swap: { plan_item_id: "light" },
    });
    expect(offers[0]!.message_de).toContain("(12–15 Wiederholungen)");
  });
  test("a stuck heavy day is seen beside a light day that improves", async () => {
    const offers = await about(
      twoDays(same(5), [12, 12, 12, 12, 13, 13, 14, 14]),
    );
    expect(offers).toHaveLength(1);
    expect(offers[0]!.kind).toBe("plateau");
    expect(offers[0]!.message_de).toContain("(5–6 Wiederholungen)");
    if (offers[0]!.swap) expect(offers[0]!.swap.plan_item_id).toBe("heavy");
  });
  test("both days stuck are one offer", async () => {
    expect(await about(twoDays(same(5), same(12)))).toHaveLength(1);
  });
  test("a best done to failure is a best: no plateau", async () => {
    const data = twoDays(same(5), [12, 12, 12, 12, 13, 13, 14, 14]);
    const best = {
      ...data,
      sets: data.sets.map((s) =>
        s.set_id === "heavy7-2" ? { ...s, set_type: "failure", reps: 6 } : s,
      ),
    } as ArnoldDataset;
    expect(await about(best)).toEqual([]);
  });
});
