import { ArnoldExerciseSchema } from "../src/shared/arnold-schema-v1.js";
import { expect, it } from "vitest";
import { similarExercises } from "../src/analytics/alternatives.js";
import {
  exercise,
  dataset,
  plan,
  planItem,
  workout,
} from "./fixtures/arnold-analytics.js";
import { nextSession } from "../src/analytics/home.js";
import {
  prepareAnalytics,
  buildHomeAnalytics,
} from "../src/analytics/index.js";
it("offers the same movement family first, then the same muscle", () => {
  const catalog = [
    exercise({
      exercise_id: "base",
      family_key: "press",
      primary_muscle: " chest ",
    }),
    exercise({ exercise_id: "z", family_key: "press", name_de: "Zug" }),
    exercise({
      exercise_id: "a",
      family_key: "other",
      primary_muscle: "CHEST",
      name_de: "Andere",
    }),
    exercise({
      exercise_id: "retired",
      family_key: "press",
      status: "retired",
    }),
  ];
  expect(
    similarExercises(
      catalog.map((v) => ArnoldExerciseSchema.parse(v)),
      "base",
    ).map((e) => e.exercise_id),
  ).toEqual(["z", "a"]);
  expect(
    similarExercises(
      catalog.map((v) => ArnoldExerciseSchema.parse(v)),
      "missing",
    ),
  ).toEqual([]);
  expect(catalog.map((e) => e.exercise_id)).toEqual([
    "base",
    "z",
    "a",
    "retired",
  ]);
});
it("exports the exact next-session rule used by the home screen", () => {
  const data = dataset({ plans: [plan()], planItems: [planItem()] });
  expect(nextSession(prepareAnalytics(data))).toEqual(
    buildHomeAnalytics(data).next_session,
  );
  expect(
    nextSession(prepareAnalytics(dataset({ plans: [], planItems: [] }))),
  ).toBeNull();
});

it("keeps the rotation when the plan gets a new version", () => {
  // Stress test K10: after "one more set" the plan is version 2. The
  // session done today belongs to version 1 and must still count.
  const items = (version: string) => [
    planItem({
      plan_item_id: `${version}-a`,
      plan_version_id: version,
      session_id: "session-a",
      session_name: "Bankdrücken & Rücken",
      session_order: 1,
    }),
    planItem({
      plan_item_id: `${version}-b`,
      plan_version_id: version,
      session_id: "session-b",
      session_name: "Kniebeugen & Beine",
      session_order: 2,
    }),
  ];
  const next = (parts: Parameters<typeof dataset>[0]) =>
    nextSession(prepareAnalytics(dataset(parts)))!.session_id;
  const v2 = plan({ plan_version_id: "plan-v2", version_no: 2 });
  const v1 = plan({
    status: "archived",
    retired_at_utc: "2026-01-06T06:00:00Z",
  });
  const done = workout({ plan_version_id: "plan-v1", session_id: "session-a" });
  expect(
    next({
      plans: [v1, v2],
      planItems: [...items("plan-v1"), ...items("plan-v2")],
      workouts: [done],
    }),
  ).toBe("session-b");
  // Another id, same name (the session was re-created): the name counts.
  expect(
    next({
      plans: [v2],
      planItems: items("plan-v2"),
      workouts: [
        workout({
          session_name_snapshot: "Bankdrücken & Rücken",
        }),
      ],
    }),
  ).toBe("session-b");
  // A newer workout of a session this plan does not have is skipped.
  expect(
    next({
      plans: [
        v1,
        v2,
        plan({
          plan_version_id: "plan-adj",
          version_no: 3,
          status: "archived",
          retired_at_utc: "2026-01-07T06:00:00Z",
        }),
      ],
      planItems: [
        ...items("plan-v1"),
        ...items("plan-v2"),
        planItem({
          plan_item_id: "adj-1",
          plan_version_id: "plan-adj",
          session_id: "full-body-1",
          session_name: "Ganzkörper kurz",
        }),
      ],
      workouts: [
        done,
        workout({
          workout_id: "w-2",
          workout_date_local: "2026-01-06",
          plan_version_id: "plan-adj",
          session_id: "full-body-1",
          session_name_snapshot: "Ganzkörper kurz",
        }),
      ],
    }),
  ).toBe("session-b");
});
