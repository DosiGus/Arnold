/**
 * Test-Server für den Skill-Vergleich: 30 Tage ERFUNDENER Trainingsverlauf,
 * nur im Arbeitsspeicher. Keine Datenbank, keine Anmeldung, kein echtes Konto.
 * Nur für den Vergleich, nicht zum Mergen gedacht.
 *
 * Start im Arnold-Ordner:
 *   ARNOLD_ENV=development STORAGE_MODE=arnold_fixture ARNOLD_WRITE_MODE=fixture \
 *   AUTH_MODE=open ARNOLD_TOOL_LOG=json PORT=8799 \
 *   ALLOWED_HOSTS=<tunnelname>,127.0.0.1,localhost \
 *   npx tsx scripts/testverlauf-server.mts
 * TEST_TODAY=JJJJ-MM-TT hält den Datenstand über mehrere Tage gleich.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const repo = process.cwd();
const load = (p: string) => import(pathToFileURL(resolve(repo, p)).href);

for (const [key, want] of [
  ["STORAGE_MODE", "arnold_fixture"],
  ["AUTH_MODE", "open"],
  ["ARNOLD_ENV", "development"],
] as const)
  if (process.env[key] !== want)
    throw new Error(`${key} muss ${want} sein (nur erfundene Daten).`);

const { createHttpApp } = await load("src/server/http.ts");
const { createFixtureOnboarding } = await load(
  "src/server/onboarding/fixture.ts",
);
const { planFixtureDataset } = await load("src/server/plan/fixture.ts");
const { catalogRow } = await load("src/server/account/catalog.ts");
const { STARTER_EXERCISES } = await load(
  "src/shared/exercise-starter-catalog.ts",
);
const { ArnoldDatasetSchema } = await load("src/shared/arnold-schema-v1.ts");
const { MOBILITY_CATALOG, MOBILITY_CATALOG_VERSION } = await load(
  "src/shared/mobility-catalog.ts",
);
const { buildMobilityRoutine } = await load("src/analytics/mobility/timing.ts");

const today =
  process.env.TEST_TODAY ??
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format();
const ago = (days: number) => {
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
};

const OLD = `${ago(35)}T06:00:00.000Z`;
const technical = { created_at_utc: OLD, updated_at_utc: OLD, row_revision: 1 };
const PLAN = "test-plan-v1";

const base = planFixtureDataset("empty");
const exercises = STARTER_EXERCISES.map((e: unknown) => catalogRow(e, OLD));
const byId = new Map<string, any>(
  exercises.map((e: any) => [e.exercise_id, e]),
);

type Item = [
  exercise: string,
  sets: number,
  min: number,
  max: number,
  rest: number,
];
const SESSIONS: { id: string; name: string; items: Item[] }[] = [
  {
    id: "test-s-a",
    name: "Ganzkörper A",
    items: [
      ["bench-press", 3, 6, 10, 150],
      ["squat", 3, 6, 8, 180],
      ["seated-cable-row", 3, 8, 12, 90],
    ],
  },
  {
    id: "test-s-b",
    name: "Ganzkörper B",
    items: [
      ["overhead-press", 3, 6, 10, 120],
      ["romanian-deadlift", 3, 8, 10, 150],
      ["lat-pulldown", 3, 8, 12, 90],
    ],
  },
];

/**
 * Zehn Krafttrainings in 30 Tagen mit zehn Tagen Lücke (Tag 21 bis Tag 10).
 * Bankdrücken steht fünfmal bei 80 kg und denselben Wiederholungen; Kniebeugen
 * steigen jedes Mal; Schulterdrücken und Latzug steigen langsam.
 */
type Done = {
  ago: number;
  session: number;
  sets: Record<string, [number, number[]]>;
};
const DONE: Done[] = [
  {
    ago: 30,
    session: 0,
    sets: {
      "bench-press": [80, [8, 7, 7]],
      squat: [90, [8, 8, 8]],
      "seated-cable-row": [50, [10, 10, 9]],
    },
  },
  {
    ago: 28,
    session: 1,
    sets: {
      "overhead-press": [40, [8, 8, 7]],
      "romanian-deadlift": [80, [9, 9, 8]],
      "lat-pulldown": [55, [10, 10, 9]],
    },
  },
  {
    ago: 26,
    session: 0,
    sets: {
      "bench-press": [80, [8, 7, 7]],
      squat: [92.5, [8, 8, 8]],
      "seated-cable-row": [50, [11, 11, 10]],
    },
  },
  {
    ago: 23,
    session: 1,
    sets: {
      "overhead-press": [40, [9, 9, 8]],
      "romanian-deadlift": [80, [10, 10, 10]],
      "lat-pulldown": [55, [11, 11, 10]],
    },
  },
  {
    ago: 21,
    session: 0,
    sets: {
      "bench-press": [80, [8, 7, 7]],
      squat: [95, [8, 8, 8]],
      "seated-cable-row": [50, [12, 12, 12]],
    },
  },
  {
    ago: 10,
    session: 1,
    sets: {
      "overhead-press": [40, [9, 9, 9]],
      "romanian-deadlift": [82.5, [8, 8, 8]],
      "lat-pulldown": [55, [12, 11, 11]],
    },
  },
  {
    ago: 8,
    session: 0,
    sets: {
      "bench-press": [80, [8, 7, 7]],
      squat: [97.5, [8, 8, 8]],
      "seated-cable-row": [52.5, [9, 9, 8]],
    },
  },
  {
    ago: 5,
    session: 1,
    sets: {
      "overhead-press": [40, [10, 10, 10]],
      "romanian-deadlift": [82.5, [9, 9, 9]],
      "lat-pulldown": [55, [12, 12, 12]],
    },
  },
  {
    ago: 3,
    session: 0,
    sets: {
      "bench-press": [80, [8, 7, 7]],
      squat: [100, [8, 8, 8]],
      "seated-cable-row": [52.5, [10, 10, 9]],
    },
  },
  {
    ago: 1,
    session: 1,
    sets: {
      "overhead-press": [42.5, [7, 7, 6]],
      "romanian-deadlift": [82.5, [10, 10, 9]],
      "lat-pulldown": [60, [8, 8, 8]],
    },
  },
];

/** Vier lockere Läufe, der letzte vor 22 Tagen: gut drei Wochen Laufpause. */
const RUNS: [ago: number, meters: number, perKm: number, hr: number][] = [
  [29, 5000, 400, 142],
  [27, 6000, 396, 143],
  [25, 5000, 392, 141],
  [22, 8000, 398, 145],
];

const planItems = SESSIONS.flatMap((s, si) =>
  s.items.map(([exercise_id, sets, min, max, rest], i) => {
    const e = byId.get(exercise_id);
    if (!e) throw new Error(`Übung fehlt im Katalog: ${exercise_id}`);
    return {
      plan_item_id: `${s.id}-i${i + 1}`,
      plan_version_id: PLAN,
      session_id: s.id,
      session_order: si + 1,
      session_name: s.name,
      exercise_id,
      exercise_order: i + 1,
      target_sets: sets,
      rep_min: min,
      rep_max: max,
      target_load_kg: DONE.find((d) => d.sets[exercise_id])!.sets[
        exercise_id
      ][0],
      target_load_basis: e.default_load_basis,
      target_execution_mode: e.default_execution_mode,
      target_implement_count: e.default_implement_count,
      rest_seconds: rest,
      notes: null,
      status: "active",
      row_revision: 1,
    };
  }),
);

const workouts: unknown[] = [];
const sets: unknown[] = [];
for (const d of DONE) {
  const s = SESSIONS[d.session];
  const date = ago(d.ago);
  const start = `${date}T17:00:00.000Z`;
  const end = `${date}T18:00:00.000Z`;
  const workout_id = `test-w-${date}`;
  workouts.push({
    workout_id,
    workout_date_local: date,
    timezone: "Europe/Berlin",
    started_at_utc: start,
    ended_at_utc: end,
    plan_version_id: PLAN,
    session_id: s.id,
    session_name_snapshot: s.name,
    status: "completed",
    source: "chat",
    notes: null,
    created_at_utc: start,
    updated_at_utc: end,
    row_revision: 2,
  });
  s.items.forEach(([exercise_id], i) => {
    const [kg, reps] = d.sets[exercise_id];
    const e = byId.get(exercise_id);
    reps.forEach((r, n) =>
      sets.push({
        set_id: `test-set-${date}-${i + 1}-${n + 1}`,
        workout_id,
        exercise_id,
        plan_item_id: `${s.id}-i${i + 1}`,
        exercise_name_snapshot: e.name_de,
        exercise_order: i + 1,
        set_number: n + 1,
        set_type: "working",
        reps: r,
        reps_basis: "total",
        load_kg: kg,
        load_basis: e.default_load_basis,
        implement_count: e.default_implement_count,
        execution_mode: e.default_execution_mode,
        side: "both",
        rpe: null,
        rir: null,
        notes: null,
        status: "active",
        source: "chat",
        created_at_utc: start,
        updated_at_utc: start,
        row_revision: 1,
      }),
    );
  });
}

const runs = RUNS.map(([days, meters, perKm, hr]) => {
  const date = ago(days);
  const timer = Math.round((meters / 1000) * perKm);
  const start = `${date}T08:00:00.000Z`;
  const end = new Date(Date.parse(start) + timer * 1000).toISOString();
  const workout_id = `test-run-${date}`;
  workouts.push({
    workout_id,
    workout_date_local: date,
    timezone: "Europe/Berlin",
    started_at_utc: start,
    ended_at_utc: end,
    plan_version_id: null,
    session_id: null,
    session_name_snapshot: "Lockerer Lauf",
    status: "completed",
    source: "sync",
    notes: null,
    created_at_utc: end,
    updated_at_utc: end,
    row_revision: 1,
    activity_type: "run",
  });
  return {
    workout_id,
    run_type: "base",
    environment: "outdoor",
    prescription: null,
    rationale: null,
    rules_version: null,
    timer_s: timer,
    elapsed_s: timer,
    distance_m: meters,
    distance_source: "gps",
    ascent_m: null,
    descent_m: null,
    cadence_spm: null,
    calories_kcal: null,
    te_aerobic: null,
    te_anaerobic: null,
    rpe: null,
    splits_100m: Array.from({ length: meters / 100 }, (_, i) =>
      Math.round(((i + 1) * perKm) / 10),
    ),
    pause_count: 0,
    result_source: "watch",
    hr_status: "recorded",
    hr_avg_bpm: hr,
    hr_max_bpm: hr + 14,
    hr_zone_seconds: null,
    created_at_utc: end,
    updated_at_utc: end,
    row_revision: 1,
  };
});

const routine = [8, 9, 10, 7, 6]
  .map((n) =>
    buildMobilityRoutine({
      kind: "morning",
      minutes: 10,
      exercise_ids: MOBILITY_CATALOG.slice(0, n).map((e: any) => e.id),
    }),
  )
  .find((r: any) => r.ok) as any;
if (!routine) throw new Error(`Morgenroutine nicht baubar.`);

const dataset = ArnoldDatasetSchema.parse({
  ...base,
  exercises,
  plans: [
    {
      ...technical,
      plan_version_id: PLAN,
      plan_family_id: "test-plan",
      version_no: 1,
      name: "Ganzkörper und Laufen",
      split_key: null,
      status: "active",
      goal_key: "hypertrophy",
      days_per_week: 4,
      activated_at_utc: OLD,
      retired_at_utc: null,
    },
  ],
  planItems,
  planRunSessions: [3, 6].map((weekday, i) => ({
    plan_run_session_id: `test-prs-${i + 1}`,
    plan_version_id: PLAN,
    session_id: `test-s-run-${i + 1}`,
    session_order: 3 + i,
    session_name: "Lockerer Lauf",
    run_type: "base",
    template: { level: 0, minutes: [30, 50] },
    preferred_weekday: weekday,
    status: "active",
    row_revision: 1,
  })),
  planMobilitySessions: [
    {
      plan_mobility_session_id: "test-pms-1",
      plan_version_id: PLAN,
      session_id: "test-s-morning",
      session_name: "Morgenroutine",
      session_order: 5,
      kind: "morning",
      placement: "own_day",
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      after_session_id: null,
      minutes: 10,
      template: {
        catalog_version: MOBILITY_CATALOG_VERSION,
        rules_version: routine.rules_version,
        exercise_ids: routine.items.map((i: any) => i.exercise_id),
        items: routine.items,
        total_s: routine.total_s,
      },
      status: "active",
      row_revision: 1,
    },
  ],
  runProfiles: [
    {
      ...technical,
      run_profile_id: "test-run-profile",
      goal: "fitness",
      race_date: null,
      target_time_s: null,
      reference_distance_m: null,
      reference_time_s: null,
      reference_date: null,
      reference_source: null,
      running_experience_months: 18,
      runs_per_week: 2,
      long_run_weekday: null,
      preferred_environment: "outdoor",
      base_minutes_per_week: 75,
      longest_run_4w_min: 53,
      alarm_settings: null,
    },
  ],
  mobilityProfiles: [
    {
      ...technical,
      mobility_profile_id: "test-mobility-profile",
      wants: true,
      morning_weekdays: [1, 2, 3, 4, 5, 6, 7],
      morning_minutes: 10,
      sessions_placement: null,
      sessions_per_week: null,
      sessions_minutes: null,
      stiff_areas: ["neck", "shoulders", "upper_back"],
      has_mat: true,
    },
  ],
  workouts,
  sets,
  runs,
});

if (process.env.TEST_CHECK_ONLY) {
  console.log(
    `Datenstand gültig: ${workouts.length} Einheiten, ${sets.length} Sätze.`,
  );
  process.exit(0);
}
const port = Number(process.env.PORT ?? 8799);
createHttpApp({
  host: "127.0.0.1",
  env: process.env,
  workoutRuntime: createFixtureOnboarding({ dataset }),
}).listen(port, "127.0.0.1", (error?: Error) => {
  // Express ruft das auch auf, wenn der Port belegt ist.
  if (error) throw error;
  console.log(
    `Testverlauf bereit (Stichtag ${today}): http://localhost:${port}/mcp`,
  );
});
