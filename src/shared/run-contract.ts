/**
 * Running: the shared vocabulary and the watch payloads (ARN-RUN).
 *
 * Only schemas and pure helpers live here: no routes, no tools, no rules.
 * The stored rows (runs, segments, run sessions, run profile) are part of the
 * raw data schema in `arnold-schema-v1.ts`; this file defines the values they
 * use and the compact JSON the watch exchanges under `/api/watch/v1/runs`.
 *
 * Wire conventions, as for the strength routes: integers are seconds, metres,
 * whole minutes or beats per minute; nothing is rounded on the wire; a value
 * that is not known stays null, never 0. GPS coordinates never appear here
 * (D-RUN-08). Heart-rate values are optional everywhere and only stored with
 * the health consent (D-RUN-07).
 */
import { z } from "zod";
import { CardioModalitySchema } from "./planner-contract.js";

// This module is a leaf: arnold-schema-v1.ts builds the stored run rows from
// it, so it must not import that file (or watch-contract.ts, which does).
// The two schemas below therefore repeat RunIdSchema and
// utc; tests/run-contract.test.ts keeps them equal.

/** Same rule as RunIdSchema, capped for the watch. */
export const RunIdSchema = z
  .string()
  .min(1)
  .max(64)
  .refine(
    (value) => value === value.trim() && !/[\u0000-\u001f\u007f]/.test(value),
    "ID darf keine Rand-Leerzeichen oder Steuerzeichen enthalten.",
  );
const utc = z.iso
  .datetime()
  .refine(
    (value) => value.endsWith("Z"),
    "Zeitstempel muss UTC mit Z verwenden.",
  );
/** Watch API version of the run routes; equal to WATCH_API_VERSION. */
export const RUN_WATCH_API_VERSION = 1;

/* ------------------------------------------------------------- vocabulary */

/**
 * Run types (spec "Laufarten"). The position in this list is the wire code
 * `k`, so the list is append-only: never reorder or remove an entry.
 */
export const RUN_TYPES = [
  "recovery", // 0 Regeneration
  "base", // 1 Grundlage (Zone 2)
  "long", // 2 Langer Lauf
  "progression", // 3 Steigerungslauf
  "tempo", // 4 Tempodauerlauf
  "threshold_intervals", // 5 Schwellenintervalle
  "intervals", // 6 Intervalle (VO2max)
  "repetitions", // 7 Kurze Wiederholungen, Sprints
  "strides", // 8 Steigerungen
  "hills", // 9 Bergläufe
  "fartlek", // 10 Fahrtspiel
  "run_walk", // 11 Lauf-Geh
  "test", // 12 Test, Wettkampf
  "free", // 13 Freier Lauf
] as const;
export const RunTypeSchema = z.enum(RUN_TYPES);
export type RunType = z.infer<typeof RunTypeSchema>;

/**
 * Run types that count as hard (spec "Wochenplanung": at most two per week):
 * the hard class and the moderate class of F43. Fartlek and progression
 * count as hard (D-027); long runs count as leg-demanding, not as hard, and
 * strides do not count at all. The single source: `planner/run-classes.ts`
 * derives its classes from this list.
 */
export const HARD_RUN_TYPES: readonly RunType[] = [
  "tempo",
  "threshold_intervals",
  "intervals",
  "repetitions",
  "hills",
  "test",
  "fartlek",
  "progression",
];

/** Where the run happens. Position = wire code `e` (append-only). */
export const RUN_ENVIRONMENTS = ["outdoor", "treadmill", "track"] as const;
export const RunEnvironmentSchema = z.enum(RUN_ENVIRONMENTS);
export type RunEnvironment = z.infer<typeof RunEnvironmentSchema>;

/** Where a run's distance comes from (D-RUN-13: treadmill is "sensor"). */
export const RunDistanceSourceSchema = z.enum([
  "gps",
  "sensor",
  "corrected",
  "manual",
]);
/** Who delivered a run's result. */
export const RunResultSourceSchema = z.enum(["watch", "chat", "screenshot"]);

/**
 * Why heart-rate values of a run are there or not ("NULL mit Grund").
 * Only `recorded` carries values; everything else leaves them null.
 */
export const RunHrStatusSchema = z.enum([
  "recorded",
  "no_consent",
  "no_sensor",
  "not_provided",
  "consent_revoked",
]);

/** Segment kinds. Position = wire code (append-only). `lap` only in results. */
export const RUN_SEGMENT_KINDS = [
  "warmup", // 0 Aufwärmen
  "work", // 1 Belastung
  "recovery", // 2 Erholung
  "cooldown", // 3 Auslaufen
  "rest", // 4 Stehpause
  "lap", // 5 Kilometerrunde eines freien Laufs (nur Ergebnis)
] as const;
export const RunSegmentKindSchema = z.enum(RUN_SEGMENT_KINDS);
/** The kinds a prescription may use (0–4). */
export const RUN_PRESCRIPTION_SEGMENT_KINDS = 5;

/** Duration types. Position = wire code. */
export const RUN_DURATION_TYPES = ["open", "seconds", "meters"] as const;
export const RunDurationTypeSchema = z.enum(RUN_DURATION_TYPES);

/** Target types. Position = wire code. */
export const RUN_TARGET_TYPES = [
  "none", // 0
  "hr_zone", // 1 Pulszone von, bis (1–5)
  "pace", // 2 Tempo in s/km: schnell, langsam
  "hr_bpm", // 3 Puls in Schlägen von, bis
  "rpe", // 4 Anstrengung von, bis (1–10)
] as const;
export const RunTargetTypeSchema = z.enum(RUN_TARGET_TYPES);

/** How a finished segment ended. */
export const RunSegmentStatusSchema = z.enum([
  "completed",
  "skipped",
  "ended_early",
]);

/** Run goals in version 1 (D-RUN-10). */
export const RunGoalSchema = z.enum(["fitness", "5k", "10k", "half_marathon"]);
/** Where a reference performance comes from (never a normal training run). */
export const RunReferenceSourceSchema = z.enum(["test", "race", "user"]);

/* ------------------------------------------------------------------ limits */

/** Upper bounds shared by schema, database checks and the watch memory plan. */
export const RUN_LIMITS = {
  /** Seconds in a prescription, a target or a reference (10 h). */
  maxSeconds: 36_000,
  /**
   * Seconds of a run that was done (24 h). Told to the watch as `ms`; apps
   * before 0.4.0, and any app without `ms`, cut at 10 h.
   */
  maxResultSeconds: 86_400,
  /** Metres of one run or segment (100 km). */
  maxMeters: 100_000,
  /** Executed segments of one run, wire segments of one prescription. */
  maxSegments: 80,
  /** 100 m splits: 60 km. */
  maxSplits: 600,
  /** Name on the wire, in characters. */
  wireName: 24,
  /** Hint on the wire, in characters. */
  wireHint: 160,
  /** Planned runs in `GET /runs/upcoming` (today + six days). */
  upcomingRuns: 7,
} as const;

/** Wire budgets in UTF-8 bytes (spec "Uhr-Schnittstelle"). */
export const RUN_WATCH_BUDGET_BYTES = {
  upcoming: 1500,
  prescriptionTypical: 1500,
  prescription: 3000,
  result: 64 * 1024,
} as const;

/** UTF-8 size of a JSON body as the watch receives it. */
export const jsonBytes = (value: unknown) =>
  Buffer.byteLength(JSON.stringify(value), "utf8");

const int = z.number().int();
const nonneg = int.nonnegative();
const positive = int.positive();
const resultSeconds = nonneg.max(RUN_LIMITS.maxResultSeconds);
const meters = nonneg.max(RUN_LIMITS.maxMeters);
const bpm = int.min(30).max(250);
const rpe = int.min(1).max(10);
const code = (values: readonly string[]) => nonneg.max(values.length - 1);
/** Short text without control characters, e.g. a name on the watch. */
const wireText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine(
      (value) => value.trim() === value && !/[\u0000-\u001f\u007f]/.test(value),
      "Keine Rand-Leerzeichen oder Steuerzeichen.",
    );

/* ------------------------------------------------------- segment encoding */

/**
 * One prescribed segment as numbers: [kind, duration type, duration value,
 * target type, low, high].
 *
 * - kind 0–4: warmup, work, recovery, cooldown, rest.
 * - duration type 0 open (until the lap key, value 0), 1 seconds, 2 metres.
 * - target type 0 none (low = high = 0), 1 heart-rate zone (1–5), 2 pace in
 *   seconds per km (low = fast, high = slow), 3 heart rate in bpm, 4 effort
 *   (RPE 1–10). Always low ≤ high.
 */
export const RunSegmentTupleSchema = z
  .tuple([
    code(RUN_SEGMENT_KINDS).max(RUN_PRESCRIPTION_SEGMENT_KINDS - 1),
    code(RUN_DURATION_TYPES),
    nonneg,
    code(RUN_TARGET_TYPES),
    nonneg,
    nonneg,
  ])
  .superRefine(([, durationType, value, targetType, low, high], ctx) => {
    const issue = (message: string) =>
      ctx.addIssue({ code: "custom", message });
    if (durationType === 0 && value !== 0)
      issue("An open segment has duration value 0.");
    if (durationType === 1 && (value < 1 || value > RUN_LIMITS.maxSeconds))
      issue("Seconds out of range.");
    if (durationType === 2 && (value < 1 || value > RUN_LIMITS.maxMeters))
      issue("Metres out of range.");
    const range: Record<number, [number, number]> = {
      0: [0, 0],
      1: [1, 5],
      2: [120, 1200],
      3: [30, 250],
      4: [1, 10],
    };
    const [min, max] = range[targetType];
    if (low < min || high > max || low > high)
      issue("Target bounds out of range or low > high.");
  });
export type RunSegmentTuple = z.infer<typeof RunSegmentTupleSchema>;

/** [first segment, last segment, count]: segments first..last run count times. */
export const RunRepeatSchema = z
  .tuple([nonneg, nonneg, int.min(2).max(50)])
  .refine(([first, last]) => first <= last, "first > last.");

/**
 * Alarm parameters of one alarm (D-RUN-11): [dwell s, tolerance, warm-up s,
 * repeat lock s]. Tolerance is bpm for heart rate, s/km for pace. The
 * warm-up is the time at the start of the run (heart rate) or of the segment
 * (pace) in which the alarm stays silent.
 */
export const RunAlarmTupleSchema = z.tuple([
  int.min(1).max(600),
  int.min(0).max(120),
  int.min(0).max(3600),
  int.min(0).max(3600),
]);
/** Alarms of a prescription; an absent key means that alarm is off. */
export const RunAlarmsSchema = z.strictObject({
  /** Heart rate too high. */
  hi: RunAlarmTupleSchema.optional(),
  /** Heart rate too low (only with heart-rate targets in tempo work). */
  lo: RunAlarmTupleSchema.optional(),
  /** Pace outside the band (only segments ≥ 2 min or ≥ 400 m, D-RUN-12). */
  pace: RunAlarmTupleSchema.optional(),
});

/** Expanded number of segments a prescription runs through. */
export function expandedSegmentCount(
  segments: readonly unknown[],
  repeats: readonly (readonly [number, number, number])[] = [],
): number {
  let total = segments.length;
  for (const [first, last, count] of repeats)
    total += (last - first + 1) * (count - 1);
  return total;
}

/**
 * A prescription ("Vorgabe"), compact. Stored as the snapshot in
 * `runs.prescription` and sent to the watch by `GET /runs/:id`.
 *
 * k=run type code, n=name, e=environment code, s=segments, rp=repeats,
 * a=alarms, h=hint, dr=drink reminder [from minute, every minutes],
 * r=expected effort (preselected on the watch).
 */
export const RunPrescriptionSchema = z
  .strictObject({
    k: code(RUN_TYPES),
    n: wireText(RUN_LIMITS.wireName),
    e: code(RUN_ENVIRONMENTS),
    s: z.array(RunSegmentTupleSchema).min(1).max(RUN_LIMITS.maxSegments),
    rp: z.array(RunRepeatSchema).max(10).optional(),
    a: RunAlarmsSchema.optional(),
    h: wireText(RUN_LIMITS.wireHint).optional(),
    dr: z.tuple([int.min(1).max(600), int.min(1).max(600)]).optional(),
    r: rpe.optional(),
  })
  .superRefine((value, ctx) => {
    const repeats = value.rp ?? [];
    let previousLast = -1;
    repeats.forEach(([first, last], i) => {
      if (last >= value.s.length)
        ctx.addIssue({
          code: "custom",
          path: ["rp", i],
          message: "Repeat refers to a missing segment.",
        });
      if (first <= previousLast)
        ctx.addIssue({
          code: "custom",
          path: ["rp", i],
          message: "Repeats must be sorted and must not overlap.",
        });
      previousLast = last;
    });
    if (expandedSegmentCount(value.s, repeats) > RUN_LIMITS.maxSegments)
      ctx.addIssue({
        code: "custom",
        path: ["rp"],
        message: `At most ${RUN_LIMITS.maxSegments} segments after repeats.`,
      });
  })
  .readonly();
export type RunPrescription = z.infer<typeof RunPrescriptionSchema>;

/**
 * Template of a run session in a plan version (`plan_run_sessions.template`):
 * the starting level of the progression and the bounds the engine keeps to.
 * Ranges are [min, max]. The engine (src/analytics/running) gives the levels
 * their meaning.
 */
export const RunSessionTemplateSchema = z
  .strictObject({
    level: nonneg.max(100),
    minutes: z.tuple([positive, positive]).nullable().optional(),
    meters: z.tuple([positive, positive]).nullable().optional(),
    repetitions: z.tuple([positive, positive]).nullable().optional(),
    environment: RunEnvironmentSchema.nullable().optional(),
  })
  .superRefine((value, ctx) => {
    for (const key of ["minutes", "meters", "repetitions"] as const) {
      const range = value[key];
      if (range && range[0] > range[1])
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "min > max.",
        });
    }
  })
  .readonly();
export type RunSessionTemplate = z.infer<typeof RunSessionTemplateSchema>;

/** Alarm preferences of the run profile. */
export const RunAlarmSettingsSchema = z
  .strictObject({
    hr: z.boolean(),
    pace: z.boolean(),
    km_split: z.boolean(),
  })
  .readonly();

/**
 * Heart-rate zone bounds from the Garmin profile (D-RUN-06): six ascending
 * values, as Garmin delivers them (zone 1 from b[0] to b[1] … zone 5 up to
 * b[5]).
 */
export const RunHrZoneBoundsSchema = z
  .array(bpm)
  .length(6)
  .refine(
    (b) => b.every((value, i) => i === 0 || value > b[i - 1]),
    "Zone bounds must be strictly ascending.",
  );

/** Seconds in heart-rate zones 1–5. */
export const RunZoneSecondsSchema = z.array(resultSeconds).length(5);

/** Cumulative timer seconds at each full 100 m (D-RUN-14), non-decreasing. */
export const RunSplitsSchema = z
  .array(resultSeconds)
  .max(RUN_LIMITS.maxSplits)
  .refine(
    (splits) => splits.every((value, i) => i === 0 || value >= splits[i - 1]),
    "Splits must not decrease.",
  );

/* ------------------------------------------------------- watch payloads */

const envelope = {
  api_version: z.literal(RUN_WATCH_API_VERSION),
  min_app_version: z.string().regex(/^\d+\.\d+\.\d+$/),
};

/**
 * One entry of `GET /runs/upcoming`: id (planned workout or plan run
 * session), d=date (absent for the next run from the plan), n=name, k=run
 * type code, m=minutes, dm=metres (null when the run is not set by it),
 * e=environment code, tag=ETag of `GET /runs/:id`.
 */
export const WatchRunEntrySchema = z.strictObject({
  id: RunIdSchema,
  d: z.iso.date().optional(),
  n: wireText(RUN_LIMITS.wireName),
  k: code(RUN_TYPES),
  m: int.min(1).max(600).nullable(),
  dm: int.min(1).max(RUN_LIMITS.maxMeters).nullable(),
  e: code(RUN_ENVIRONMENTS),
  tag: z.string().regex(/^[A-Za-z0-9_-]{1,16}$/),
});

/**
 * `GET /runs/upcoming`: d=today in the user's time zone, hc=health consent
 * (heart-rate values may be sent), runs=planned runs today and the next six
 * days (dated, ascending), next=the next run session of the active plan.
 */
export const WatchRunsUpcomingSchema = z
  .strictObject({
    ...envelope,
    d: z.iso.date(),
    hc: z.boolean(),
    /** Most seconds of a run the server takes (from app 0.4.0; optional). */
    ms: int.min(1).optional(),
    runs: z.array(WatchRunEntrySchema).max(RUN_LIMITS.upcomingRuns),
    next: WatchRunEntrySchema.nullable(),
  })
  .superRefine((value, ctx) => {
    value.runs.forEach((run, i) => {
      if (!run.d)
        ctx.addIssue({
          code: "custom",
          path: ["runs", i, "d"],
          message: "Planned runs carry their date.",
        });
      else if (run.d < value.d || (i > 0 && run.d < value.runs[i - 1].d!))
        ctx.addIssue({
          code: "custom",
          path: ["runs", i, "d"],
          message: "Planned runs start today and are sorted by date.",
        });
    });
    if (value.next?.d)
      ctx.addIssue({
        code: "custom",
        path: ["next", "d"],
        message: "The next plan session has no date.",
      });
  });
export type WatchRunsUpcoming = z.infer<typeof WatchRunsUpcomingSchema>;

/**
 * One exercise of the warm-up or the running drills: n=name, h=cue, s=sides,
 * t=seconds per side, r=about so many repetitions (null for a flow). Name and
 * cue in the language of the watch.
 */
export const WatchRunExerciseSchema = z.strictObject({
  n: z.string().min(1).max(40),
  h: z.string().max(60).optional(),
  s: z.union([z.literal(1), z.literal(2)]),
  t: int.min(5).max(300),
  r: int.min(1).max(100).nullable(),
});
const watchRunPart = {
  m: int.min(1).max(60),
  ex: z.array(WatchRunExerciseSchema).min(1).max(8),
};

/**
 * What belongs around the run (app 0.5.0 on, older apps skip the key):
 * b=warm-up before the start, d=running drills. `at` says when the drills
 * come: [segment in execution order, seconds into it]; null before the start
 * (a race without a warm-up segment). Shown only, never part of the run or its result.
 */
export const WatchRunRoutineSchema = z.strictObject({
  b: z.strictObject(watchRunPart).nullable(),
  d: z
    .strictObject({
      at: z
        .tuple([nonneg.max(RUN_LIMITS.maxSegments - 1), nonneg.max(3600)])
        .nullable(),
      ...watchRunPart,
    })
    .nullable(),
});
export type WatchRunRoutine = z.infer<typeof WatchRunRoutineSchema>;

/** `GET /runs/:id`: the prescription of one planned run or plan session. */
export const WatchRunDetailSchema = z.strictObject({
  ...envelope,
  id: RunIdSchema,
  p: RunPrescriptionSchema,
  rt: WatchRunRoutineSchema.optional(),
});
export type WatchRunDetail = z.infer<typeof WatchRunDetailSchema>;

/**
 * One executed segment in `POST /runs`: i=index in execution order,
 * rep=repetition number inside its block (null outside a repeat), kind,
 * st=status, t=timer seconds, dm=metres, tz=seconds in the target band (null
 * without a target), hr=[avg, max] only with consent.
 */
export const WatchRunSegmentResultSchema = z.strictObject({
  i: nonneg.max(RUN_LIMITS.maxSegments - 1),
  rep: int.min(1).max(50).nullable(),
  kind: code(RUN_SEGMENT_KINDS),
  st: code(RunSegmentStatusSchema.options),
  t: resultSeconds,
  dm: meters,
  tz: resultSeconds.nullable(),
  hr: z.tuple([bpm, bpm]).nullable().optional(),
});

/**
 * Heart-rate summary of a run; only with the health consent. Sent without
 * consent, the server discards it and says so (spec "Fehlerfälle").
 */
export const WatchRunHeartRateSchema = z
  .strictObject({
    avg: bpm,
    max: bpm,
    zone_s: RunZoneSecondsSchema.nullable(),
    zones: RunHrZoneBoundsSchema.nullable(),
    zones_sport: z.enum(["running", "generic"]).nullable(),
  })
  .refine((v) => v.avg <= v.max, "avg > max.");

/**
 * `POST /runs`: one finished run. At most one of planned_workout_id or
 * plan_version_id + session_id; neither is a free run.
 */
export const WatchRunRequestSchema = z
  .strictObject({
    request_id: z.string().min(1).max(128),
    session_uuid: z.uuid(),
    planned_workout_id: RunIdSchema.optional(),
    plan_version_id: RunIdSchema.optional(),
    session_id: RunIdSchema.optional(),
    workout_date_local: z.iso.date(),
    utc_offset_min: int.min(-840).max(840),
    started_at_utc: utc,
    ended_at_utc: utc,
    environment: RunEnvironmentSchema,
    run_type: RunTypeSchema,
    timer_s: resultSeconds,
    elapsed_s: resultSeconds,
    distance_m: meters,
    distance_source: RunDistanceSourceSchema,
    ascent_m: meters.nullable().optional(),
    descent_m: meters.nullable().optional(),
    cadence_spm: int.min(1).max(300).nullable().optional(),
    calories_kcal: int.min(0).max(20_000).nullable().optional(),
    te_aerobic: z.number().min(0).max(5).nullable().optional(),
    te_anaerobic: z.number().min(0).max(5).nullable().optional(),
    splits: RunSplitsSchema,
    pauses: nonneg.max(1000),
    segments: z.array(WatchRunSegmentResultSchema).max(RUN_LIMITS.maxSegments),
    hr: WatchRunHeartRateSchema.nullable().optional(),
    rpe: rpe.nullable().optional(),
    confirm_duplicate: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) =>
      ctx.addIssue({ code: "custom", path: [path], message });
    if (Date.parse(v.ended_at_utc) < Date.parse(v.started_at_utc))
      issue("ended_at_utc", "Run end precedes start.");
    if (v.timer_s > v.elapsed_s)
      issue("timer_s", "Timer time exceeds elapsed time.");
    if ((v.plan_version_id === undefined) !== (v.session_id === undefined))
      issue("session_id", "plan_version_id and session_id come together.");
    if (v.planned_workout_id !== undefined && v.session_id !== undefined)
      issue(
        "planned_workout_id",
        "Either a planned run or a plan session, not both.",
      );
    if (v.splits.length * 100 > v.distance_m + 100)
      issue("splits", "More splits than the distance allows.");
    if (v.splits.some((split) => split > v.timer_s))
      issue("splits", "Split after the end of the run.");
    v.segments.forEach((segment, i) => {
      if (segment.i !== i) issue("segments", "Segments in execution order.");
      if (segment.tz !== null && segment.tz > segment.t)
        issue("segments", "Time in band exceeds segment time.");
      if (segment.hr && segment.hr[0] > segment.hr[1])
        issue("segments", "Segment avg > max.");
    });
  });
export type WatchRunRequest = z.infer<typeof WatchRunRequestSchema>;

/** hr_discarded: heart-rate values were sent without consent and dropped. */
export const WatchRunResponseSchema = z.strictObject({
  ...envelope,
  workout_id: RunIdSchema,
  replayed: z.boolean(),
  hr_discarded: z.boolean(),
});

/** `PATCH /runs/:session_uuid/rpe`. */
export const WatchRunRpeRequestSchema = z.strictObject({
  request_id: z.string().min(1).max(128),
  rpe,
});
export const WatchRunRpeResponseSchema = z.strictObject({
  ...envelope,
  workout_id: RunIdSchema,
  rpe,
  replayed: z.boolean(),
});

/** Wire code → name; throws on a code outside the list. */
export function fromCode<T extends string>(
  values: readonly T[],
  value: number,
) {
  const name = values[value];
  if (name === undefined) throw new RangeError(`Unknown code ${value}.`);
  return name;
}
/** Name → wire code. */
export const toCode = <T extends string>(values: readonly T[], name: T) =>
  values.indexOf(name);

/* ------------------------------------------------- MCP tools (RUN-007) */

/**
 * The single-run tools of ChatGPT. Arnold decides everything that can hurt
 * (paces, zones, durations, intensity); the model only passes on what the
 * user said and never invents a number. A value Arnold does not know stays
 * null with a reason (D-RUN-04), never 0.
 */
import { toolErrorSchema } from "./write-recovery.js";

const toolRequestId = z.string().min(1).max(128);
const toolDate = z.iso.date();
const toolTimezone = z
  .string()
  .min(1)
  .max(64)
  .refine((value) => {
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Unbekannte Zeitzone (IANA, z. B. Europe/Berlin).");
const toolReason = z.string().min(1).max(500);
const toolMinutes = int.min(1).max(600);
const toolMeters = int.min(1).max(RUN_LIMITS.maxMeters);
const toolWeekday = int.min(1).max(7);

/** The part of a planned run the user may choose; Arnold fills in the rest. */
const plannedRunContent = {
  run_type: RunTypeSchema,
  environment: RunEnvironmentSchema.optional(),
  minutes: toolMinutes.optional(),
  meters: toolMeters.optional(),
  fast_finish: z.boolean().optional(),
};
const oneLength = (
  value: { minutes?: number; meters?: number },
  ctx: z.RefinementCtx,
) => {
  if (value.minutes !== undefined && value.meters !== undefined)
    ctx.addIssue({
      code: "custom",
      path: ["meters"],
      message: "Dauer (minutes) oder Distanz (meters), nicht beides.",
    });
};

export const RUN_WRITE_OPERATIONS = [
  "update_run_profile",
  "plan_run",
  "update_planned_run",
  "cancel_planned_run",
  "log_run",
  "rate_run",
] as const;
export type RunWriteOperation = (typeof RUN_WRITE_OPERATIONS)[number];

/** One lap of a run the user reports (never a prescription). */
export const RunLapInputSchema = z.strictObject({
  timer_s: int.min(1).max(RUN_LIMITS.maxSeconds),
  distance_m: int.min(1).max(RUN_LIMITS.maxMeters),
});

export const RunWriteInputs = {
  update_run_profile: z
    .strictObject({
      request_id: toolRequestId,
      /** Revision of the existing profile; omitted when it is created. */
      expected_row_revision: int.positive().optional(),
      goal: RunGoalSchema.optional(),
      race_date: toolDate.nullable().optional(),
      target_time_s: int
        .positive()
        .max(RUN_LIMITS.maxSeconds)
        .nullable()
        .optional(),
      /** A test, a race or the user's own statement; null removes it. */
      reference: z
        .strictObject({
          distance_m: int.min(1).max(RUN_LIMITS.maxMeters),
          time_s: int.min(1).max(RUN_LIMITS.maxSeconds),
          date: toolDate,
          source: RunReferenceSourceSchema,
        })
        .nullable()
        .optional(),
      running_experience_months: int.min(0).max(1200).nullable().optional(),
      runs_per_week: int.min(1).max(7).optional(),
      long_run_weekday: toolWeekday.nullable().optional(),
      preferred_environment: RunEnvironmentSchema.optional(),
      base_minutes_per_week: int.min(0).max(3000).nullable().optional(),
      longest_run_4w_min: int.min(0).max(600).nullable().optional(),
      /** Planner v2 (W1-03): longest single run wanted, 30 to 240 minutes. */
      long_run_minutes_max: int.min(30).max(240).nullable().optional(),
      /** True: a hard limit, not a wish (AB-24). */
      long_run_minutes_firm: z.boolean().nullable().optional(),
      alarm_settings: RunAlarmSettingsSchema.nullable().optional(),
    })
    .refine(
      (value) =>
        Object.keys(value).some(
          (key) => key !== "request_id" && key !== "expected_row_revision",
        ),
      "Mindestens eine Angabe zum Laufprofil ändern.",
    ),
  plan_run: z
    .strictObject({
      request_id: toolRequestId,
      /** For "heute" when no date is given. */
      timezone: toolTimezone,
      workout_date_local: toolDate.optional(),
      ...plannedRunContent,
      /** Only after the user said yes to a second planned run of that type that day. */
      confirm_duplicate: z.literal(true).optional(),
    })
    .superRefine(oneLength),
  update_planned_run: z
    .strictObject({
      request_id: toolRequestId,
      workout_id: RunIdSchema,
      expected_row_revision: int.positive(),
      /** Needed with a new date. */
      timezone: toolTimezone.optional(),
      workout_date_local: toolDate.optional(),
      run_type: RunTypeSchema.optional(),
      environment: RunEnvironmentSchema.optional(),
      minutes: toolMinutes.optional(),
      meters: toolMeters.optional(),
      fast_finish: z.boolean().optional(),
    })
    .superRefine((value, ctx) => {
      oneLength(value, ctx);
      if (value.workout_date_local !== undefined && !value.timezone)
        ctx.addIssue({
          code: "custom",
          path: ["timezone"],
          message: "Mit einem neuen Datum die Zeitzone angeben.",
        });
      const content =
        value.minutes !== undefined ||
        value.meters !== undefined ||
        value.run_type !== undefined ||
        value.fast_finish !== undefined;
      if (
        content &&
        (value.run_type === undefined ||
          (value.minutes === undefined && value.meters === undefined))
      )
        ctx.addIssue({
          code: "custom",
          path: ["run_type"],
          message:
            "Zum Ändern des Inhalts run_type und minutes oder meters angeben; Arnold berechnet die Vorgabe neu.",
        });
      if (
        !content &&
        value.workout_date_local === undefined &&
        value.environment === undefined
      )
        ctx.addIssue({
          code: "custom",
          message: "Nichts zu ändern.",
        });
    }),
  cancel_planned_run: z.strictObject({
    request_id: toolRequestId,
    workout_id: RunIdSchema,
    expected_row_revision: int.positive(),
    reason: toolReason.optional(),
  }),
  log_run: z
    .strictObject({
      request_id: toolRequestId,
      timezone: toolTimezone,
      /** Local calendar day of the run; "gestern" is yesterday's date. */
      workout_date_local: toolDate,
      /** `screenshot` when the values were read from an image. */
      source: z.enum(["chat", "screenshot"]).optional(),
      /** The planned run this one fulfils. */
      planned_workout_id: RunIdSchema.optional(),
      run_type: RunTypeSchema.optional(),
      environment: RunEnvironmentSchema.optional(),
      timer_s: int.min(1).max(RUN_LIMITS.maxSeconds),
      elapsed_s: int.min(1).max(RUN_LIMITS.maxSeconds).optional(),
      distance_m: int.min(1).max(RUN_LIMITS.maxMeters),
      distance_source: RunDistanceSourceSchema.optional(),
      started_at_utc: utc.optional(),
      ascent_m: meters.optional(),
      descent_m: meters.optional(),
      cadence_spm: int.min(1).max(300).optional(),
      calories_kcal: int.min(0).max(20_000).optional(),
      rpe: rpe.optional(),
      /** Only stored with the health consent; otherwise discarded and reported. */
      hr_avg_bpm: bpm.optional(),
      hr_max_bpm: bpm.optional(),
      laps: z.array(RunLapInputSchema).max(RUN_LIMITS.maxSegments).optional(),
      notes: toolReason.optional(),
      /** Replaces a saved run: the old one is voided in the same write. */
      replaces_workout_id: RunIdSchema.optional(),
      expected_row_revision: int.positive().optional(),
      confirm_duplicate: z.literal(true).optional(),
    })
    .superRefine((value, ctx) => {
      if (value.elapsed_s !== undefined && value.timer_s > value.elapsed_s)
        ctx.addIssue({
          code: "custom",
          path: ["timer_s"],
          message: "Timerzeit länger als die Gesamtzeit.",
        });
      if ((value.hr_avg_bpm === undefined) !== (value.hr_max_bpm === undefined))
        ctx.addIssue({
          code: "custom",
          path: ["hr_avg_bpm"],
          message: "Durchschnitts- und Maximalpuls nur zusammen.",
        });
      if (
        value.hr_avg_bpm !== undefined &&
        value.hr_max_bpm !== undefined &&
        value.hr_avg_bpm > value.hr_max_bpm
      )
        ctx.addIssue({
          code: "custom",
          path: ["hr_avg_bpm"],
          message: "Durchschnittspuls über dem Maximalpuls.",
        });
      if (
        value.replaces_workout_id !== undefined &&
        value.expected_row_revision === undefined
      )
        ctx.addIssue({
          code: "custom",
          path: ["expected_row_revision"],
          message: "Zum Ersetzen ist expected_row_revision erforderlich.",
        });
      if (
        value.replaces_workout_id !== undefined &&
        value.planned_workout_id !== undefined
      )
        ctx.addIssue({
          code: "custom",
          path: ["replaces_workout_id"],
          message:
            "Entweder einen geplanten Lauf abschließen oder einen gespeicherten ersetzen.",
        });
      const lapDistance = (value.laps ?? []).reduce(
        (s, l) => s + l.distance_m,
        0,
      );
      if (value.laps?.length && lapDistance > value.distance_m + 100)
        ctx.addIssue({
          code: "custom",
          path: ["laps"],
          message: "Die Runden sind zusammen länger als die Gesamtdistanz.",
        });
    }),
  rate_run: z.strictObject({
    request_id: toolRequestId,
    workout_id: RunIdSchema,
    rpe,
    expected_row_revision: int.positive().optional(),
  }),
} as const;

export const RunReadInputs = {
  get_run_profile: z.strictObject({ timezone: toolTimezone.optional() }),
  get_run_analysis: z
    .strictObject({
      view: z.enum(["run", "week", "four_weeks"]),
      workout_id: RunIdSchema.optional(),
      /** Any day of the week; "today" when omitted. */
      date: toolDate.optional(),
      timezone: toolTimezone,
    })
    .superRefine((value, ctx) => {
      if (value.view === "run" && !value.workout_id)
        ctx.addIssue({
          code: "custom",
          path: ["workout_id"],
          message: "Für einen einzelnen Lauf workout_id angeben.",
        });
    }),
} as const;

export const RUN_ERROR_CODES = [
  "VALIDATION_ERROR",
  "WORKOUT_NOT_FOUND",
  "INVALID_STATUS_TRANSITION",
  "REVISION_CONFLICT",
  "DUPLICATE_OPERATION",
  "DUPLICATE_WORKOUT",
  "DATE_IN_FUTURE",
  "CONFIRMATION_REQUIRED",
  "SCHEMA_MISMATCH",
  "TEMPLATE_WRITE_FORBIDDEN",
  "AUTH_REQUIRED",
  "PERMISSION_DENIED",
  "STORAGE_UNAVAILABLE",
] as const;
export const RunErrorCodeSchema = z.enum(RUN_ERROR_CODES);
export type RunErrorCode = z.infer<typeof RunErrorCodeSchema>;

const nullableInt = int.nullable();

/**
 * The exercises around a planned run (`src/analytics/running/run-routine.ts`):
 * mobility before, running drills before the fast part, voluntary mobility
 * afterwards. Derived on every read, never stored and never part of the
 * minutes of the run. Seconds are per side; the cue text is in the catalog.
 */
export const RunRoutineItemSchema = z.strictObject({
  exercise_id: z.string(),
  name: z.string(),
  seconds: positive,
  sides: z.union([z.literal(1), z.literal(2)]),
  /** About so many repetitions per side; absent for holds and flows. */
  reps: positive.optional(),
});
export type RunRoutineItem = z.infer<typeof RunRoutineItemSchema>;
export const RunRoutinePartSchema = z.strictObject({
  minutes: positive,
  items: z.array(RunRoutineItemSchema).min(1),
});
export type RunRoutinePart = z.infer<typeof RunRoutinePartSchema>;
export const RunRoutineSchema = z.strictObject({
  /** Null right after strength training: the user is warm already. */
  before: RunRoutinePartSchema.nullable(),
  /** Running drills ("Lauf-ABC"): after the running-in, never cold. */
  drills: RunRoutinePartSchema.extend({
    when: z.enum(["run_in", "easy_start", "strides"]),
  }).nullable(),
  /** Always voluntary. */
  after: RunRoutinePartSchema,
});
export type RunRoutine = z.infer<typeof RunRoutineSchema>;

/** A value Arnold does not have, and why. */
export const RunUnknownSchema = z.strictObject({
  field: z.string(),
  reason: z.string(),
});

export const RunViewSchema = z.strictObject({
  workout_id: RunIdSchema,
  /** Revision of the workout; the value for expected_row_revision. */
  row_revision: int.positive(),
  workout_date_local: toolDate,
  status: z.enum(["planned", "completed", "cancelled", "voided"]),
  run_type: RunTypeSchema,
  environment: RunEnvironmentSchema,
  name: z.string().nullable(),
  hint: z.string().nullable(),
  /** What Arnold prescribed; null for a free or logged run. */
  planned: z
    .strictObject({
      total_s: nullableInt,
      distance_m: nullableInt,
      segments: int,
      has_pace_targets: z.boolean(),
      alarms: z.strictObject({
        hr: z.boolean(),
        pace: z.boolean(),
        lo: z.boolean(),
      }),
      /** What to do, step by step, in words; only while the run is planned. */
      steps: z.array(z.string()).optional(),
    })
    .nullable(),
  result: z
    .strictObject({
      result_source: RunResultSourceSchema,
      timer_s: nullableInt,
      elapsed_s: nullableInt,
      distance_m: nullableInt,
      distance_source: RunDistanceSourceSchema.nullable(),
      pace_s_per_km: nullableInt,
      rpe: nullableInt,
      hr_status: RunHrStatusSchema,
      hr_avg_bpm: nullableInt,
      hr_max_bpm: nullableInt,
      calories_kcal: nullableInt,
      cadence_spm: nullableInt,
      ascent_m: nullableInt,
      descent_m: nullableInt,
      lap_count: int,
    })
    .nullable(),
  unknown: z.array(RunUnknownSchema),
});
export type RunView = z.infer<typeof RunViewSchema>;

export const RunProfileViewSchema = z.strictObject({
  run_profile_id: RunIdSchema,
  row_revision: int.positive(),
  goal: RunGoalSchema,
  race_date: toolDate.nullable(),
  target_time_s: nullableInt,
  reference: z
    .strictObject({
      distance_m: int,
      time_s: int,
      date: toolDate,
      source: RunReferenceSourceSchema,
    })
    .nullable(),
  running_experience_months: nullableInt,
  runs_per_week: int,
  long_run_weekday: nullableInt,
  preferred_environment: RunEnvironmentSchema,
  base_minutes_per_week: nullableInt,
  longest_run_4w_min: nullableInt,
  /** Absent while not stated (016). */
  long_run_minutes_max: int.optional(),
  long_run_minutes_firm: z.boolean().optional(),
  alarm_settings: RunAlarmSettingsSchema.nullable(),
});
export type RunProfileView = z.infer<typeof RunProfileViewSchema>;

/** What Arnold derived from the profile; none of it is ever set by the model. */
export const RunProfileDerivedSchema = z.strictObject({
  experience: z.enum(["beginner", "intermediate", "advanced"]),
  /**
   * What the setup said about how long the user has run; absent = nothing.
   * The setup asks in steps: `running_experience_months` of 12 or 36 from it
   * means "at least", not an exact number.
   */
  experience_said: z.enum(["under_1_year", "1_year_or_more"]).optional(),
  reference_valid: z.boolean(),
  reference_reason: z.string().nullable(),
  reference_valid_until: toolDate.nullable(),
  vdot: z.number().nullable(),
  pace_zones: z.record(z.string(), z.unknown()).nullable(),
});

export const RunProfileResponseSchema = z.strictObject({
  profile: RunProfileViewSchema.nullable(),
  derived: RunProfileDerivedSchema,
  /** What the user should still tell Arnold for better plans. */
  missing: z.array(z.string()),
});
export type RunProfileResponse = z.infer<typeof RunProfileResponseSchema>;

export const RunWriteResultSchema = z.strictObject({
  profile: RunProfileViewSchema.nullable(),
  run: RunViewSchema.nullable(),
  /** The planned run this write took off the plan (date move, other day). */
  replaced_workout_id: RunIdSchema.nullable(),
  /** Why Arnold chose this run, in German, for the user. */
  rationale: z.array(z.string()),
  warnings: z.array(z.string()),
  /** Heart-rate values were sent without the health consent and dropped. */
  hr_discarded: z.boolean(),
});
export type RunWriteResult = z.infer<typeof RunWriteResultSchema>;

export const RunWriteResponseSchema = z
  .strictObject({
    ok: z.boolean(),
    operation: z.enum(RUN_WRITE_OPERATIONS),
    request_id: z.string(),
    replayed: z.boolean(),
    result: RunWriteResultSchema.nullable(),
    error: toolErrorSchema(RunErrorCodeSchema).nullable(),
  })
  .superRefine((value, ctx) => {
    if (
      value.ok
        ? value.result === null || value.error !== null
        : value.result !== null || value.error === null || value.replayed
    )
      ctx.addIssue({
        code: "custom",
        message:
          "Ergebnis und Fehler widersprechen dem bestätigten Operationsstatus.",
      });
  });
export type RunWriteResponse = z.infer<typeof RunWriteResponseSchema>;

export const RunAnalysisResponseSchema = z.strictObject({
  view: z.enum(["run", "week", "four_weeks"]),
  reference_date: toolDate,
  run: z
    .strictObject({
      view: RunViewSchema,
      metrics: z.record(z.string(), z.unknown()),
      /** A planned run of a plan that has it (planner pl-2 on). */
      routine: RunRoutineSchema.optional(),
      /**
       * A planned run with a planned time: the lengths it can be shortened to
       * (longest first; `minutes` is what gets stored, `ask` the value to send
       * for it) and why it ends there.
       */
      shorter: z
        .strictObject({
          lengths: z.array(
            z.strictObject({ minutes: positive, ask: positive }),
          ),
          limit_reason: z.string().nullable(),
        })
        .optional(),
    })
    .nullable(),
  weeks: z.array(
    z.strictObject({
      week_start: toolDate,
      week_end: toolDate,
      running: z.record(z.string(), z.unknown()),
      /** Strength next to running: counted, not converted into a load number. */
      strength: z.strictObject({ workouts: int, working_sets: int }),
    }),
  ),
  /** 7:28-day load ratio; null with the reason when it cannot be given. */
  load_ratio: z.record(z.string(), z.unknown()).nullable(),
  notes: z.array(z.string()),
});
export type RunAnalysisResponse = z.infer<typeof RunAnalysisResponseSchema>;

/* ------------------------------------------------------------ run week (RUN-008) */

/**
 * `schedule_run_week`, in two steps: without `confirm` (or with false) Arnold
 * only shows the proposal and changes nothing; with `confirm: true` it writes
 * exactly that proposal, once. `preview_hash` from the preview names what the
 * user saw: if the data changed in between, Arnold refuses (CONFIRMATION_REQUIRED)
 * and asks for a new preview.
 */
export const ScheduleRunWeekInputSchema = z
  .strictObject({
    /** For "heute" and the seven days from today. */
    timezone: toolTimezone,
    confirm: z.boolean().optional(),
    /** Required with confirm: true. */
    request_id: toolRequestId.optional(),
    /** Required with confirm: true; copied unchanged from the preview. */
    preview_hash: z.string().min(1).max(128).optional(),
    /** Main goal of the user for this week; Arnold derives it when absent. */
    focus: z.enum(["running", "strength"]).optional(),
    /**
     * Answer of the user to "Hattest du am Tag nach den Lauf-Geh-Einheiten
     * Schmerzen?". Only for this call (it decides the step up of a run-walk
     * level), never stored. Without it there is no step up; ask first, then
     * repeat the call (also the confirmation) with the same answer.
     */
    pain_next_day: z.boolean().optional(),
  })
  .superRefine((value, ctx) => {
    if (value.confirm === true) {
      if (!value.request_id)
        ctx.addIssue({
          code: "custom",
          path: ["request_id"],
          message: "Mit confirm: true ist request_id erforderlich.",
        });
      if (!value.preview_hash)
        ctx.addIssue({
          code: "custom",
          path: ["preview_hash"],
          message:
            "Mit confirm: true ist preview_hash aus der Vorschau erforderlich.",
        });
    }
  });
export type ScheduleRunWeekInput = z.infer<typeof ScheduleRunWeekInputSchema>;

export const GetRunWeekInputSchema = z.strictObject({
  /** Any day of the calendar week to show (Monday to Sunday); today when omitted. */
  date: toolDate.optional(),
  timezone: toolTimezone,
});
export type GetRunWeekInput = z.infer<typeof GetRunWeekInputSchema>;

export const RunWeekNoteSchema = z.strictObject({
  code: z.string(),
  text: z.string(),
  date: toolDate.optional(),
  session_id: z.string().optional(),
});

/** A run on a day of the week, planned (Arnold's proposal or stored) or done. */
export const RunWeekRunSchema = z.strictObject({
  /** Null in a preview (nothing is stored yet). */
  workout_id: RunIdSchema.nullable(),
  session_id: z.string().nullable(),
  name: z.string(),
  run_type: RunTypeSchema,
  environment: RunEnvironmentSchema,
  status: z.enum(["proposed", "planned", "completed", "cancelled", "missed"]),
  /** Level of the run session after Arnold's adaptation; null for single runs. */
  level: z.number().int().nonnegative().nullable(),
  /** Planned minutes; null = unknown (never 0). */
  minutes: z.number().nonnegative().nullable(),
  /** True when `minutes` is only reserved because the run has no target time. */
  minutes_reserved: z.boolean(),
  intense_minutes: z.number().nonnegative().nullable(),
  timer_s: z.number().int().nonnegative().nullable(),
  distance_m: z.number().int().nonnegative().nullable(),
  rpe: z.number().int().nullable(),
  /** Why Arnold changed the session for this week (shortened, converted …). */
  changed: z.boolean(),
  /** What to do, step by step, in words; planned and proposed runs only. */
  steps: z.array(z.string()).optional(),
});
export type RunWeekRun = z.infer<typeof RunWeekRunSchema>;

export const RunWeekStrengthSchema = z.strictObject({
  workout_id: RunIdSchema,
  name: z.string().nullable(),
  status: z.enum(["planned", "completed"]),
  /** True for a workout that is running: started, not finished. */
  started: z.boolean().optional(),
  working_sets: z.number().int().nonnegative().nullable(),
  leg_sets: z.number().int().nonnegative().nullable(),
  /** From six working sets for the legs; null = unknown. */
  heavy_legs: z.boolean().nullable(),
});

/**
 * A unit of the active plan that is not done and not stored yet: it comes
 * from the plan, not from an entry.
 */
export const RunWeekPlanUnitSchema = z.strictObject({
  kind: z.enum(["strength", "run", "cardio"]),
  session_id: z.string(),
  name: z.string(),
  /** `missed`: its day is over and nothing is entered for it. */
  status: z.enum(["planned", "missed"]),
  /** True when an adjustment for a while changes this unit. */
  adjusted: z.boolean(),
  /** Runs only. */
  run_type: RunTypeSchema.nullable(),
  /** Planned minutes of a run or cardio session; null = not stated. */
  minutes_min: z.number().nonnegative().nullable(),
  minutes_max: z.number().nonnegative().nullable(),
});
export type RunWeekPlanUnit = z.infer<typeof RunWeekPlanUnitSchema>;

/** A done cardio training of a day; never counted as a run. */
export const RunWeekCardioSchema = z.strictObject({
  workout_id: RunIdSchema,
  name: z.string(),
  status: z.literal("completed"),
  /** Kind of device or activity; null = not known. */
  modality: CardioModalitySchema.nullable(),
  /** Minutes done; null = unknown (never 0). */
  minutes: z.number().int().positive().nullable(),
});
export type RunWeekCardio = z.infer<typeof RunWeekCardioSchema>;

export const RunWeekDaySchema = z.strictObject({
  date: toolDate,
  weekday: z.number().int().min(1).max(7),
  is_today: z.boolean(),
  runs: z.array(RunWeekRunSchema),
  strength: z.array(RunWeekStrengthSchema),
  cardio: z.array(RunWeekCardioSchema).optional(),
  /** Open units of the plan on this day; a day with one is not free. */
  planned: z.array(RunWeekPlanUnitSchema).optional(),
});

export const RunWeekSessionSchema = z.strictObject({
  session_id: z.string(),
  session_name: z.string(),
  run_type: RunTypeSchema,
  /** Current level of the session (what the next run is prescribed at). */
  level: z.number().int().nonnegative(),
  preferred_weekday: z.number().int().min(1).max(7).nullable(),
});

export const ScheduleRunWeekResultSchema = z.strictObject({
  rules_version: z.string(),
  from: toolDate,
  to: toolDate,
  phase: z.string(),
  deload: z.boolean(),
  volume_cap_minutes: z.number(),
  max_hard: z.number().int(),
  /** Names the proposal; send it back unchanged with confirm: true. */
  preview_hash: z.string(),
  days: z.array(RunWeekDaySchema),
  /** Open units of the plan without a fixed day. */
  open_units: z.array(RunWeekPlanUnitSchema).optional(),
  dropped: z.array(
    z.strictObject({
      session_id: z.string(),
      session_name: z.string(),
      reason: z.string(),
    }),
  ),
  /** Reasons for everything Arnold changed, plus interference hints. */
  notes: z.array(RunWeekNoteSchema),
  /** The run sessions with the level they now have (written back on confirm). */
  levels: z.array(
    z.strictObject({
      session_id: z.string(),
      session_name: z.string(),
      from: z.number().int().nonnegative(),
      to: z.number().int().nonnegative(),
    }),
  ),
  /** Week rules that the proposal breaks; empty for what Arnold plans. */
  violations: z.array(z.string()),
});
export type ScheduleRunWeekResult = z.infer<typeof ScheduleRunWeekResultSchema>;

export const ScheduleRunWeekResponseSchema = z.strictObject({
  ok: z.boolean(),
  mode: z.enum(["preview", "confirmed"]),
  request_id: z.string().nullable(),
  replayed: z.boolean(),
  result: ScheduleRunWeekResultSchema.nullable(),
  error: toolErrorSchema(RunErrorCodeSchema).nullable(),
});
export type ScheduleRunWeekResponse = z.infer<
  typeof ScheduleRunWeekResponseSchema
>;

export const RunWeekResponseSchema = z.strictObject({
  today: toolDate,
  week_start: toolDate,
  week_end: toolDate,
  days: z.array(RunWeekDaySchema),
  /** Open units of the plan without a fixed day. */
  open_units: z.array(RunWeekPlanUnitSchema).optional(),
  summary: z.strictObject({
    runs_planned: z.number().int(),
    runs_completed: z.number().int(),
    runs_missed: z.number().int(),
    strength_planned: z.number().int(),
    strength_completed: z.number().int(),
    /** Minutes of completed runs; null when one of them has no time. */
    run_minutes_completed: z.number().nullable(),
    /**
     * Still to do this week: stored as planned plus open in the plan. The
     * `*_planned` counts above are the stored ones only.
     */
    runs_open: z.number().int().optional(),
    strength_open: z.number().int().optional(),
  }),
  /** The run sessions of the active plan with their current level. */
  sessions: z.array(RunWeekSessionSchema),
  /** Arnold's next proposal (nothing stored), as the preview of schedule_run_week. */
  suggestions: z.array(RunWeekRunSchema.extend({ date: toolDate })),
  notes: z.array(RunWeekNoteSchema),
});
export type RunWeekResponse = z.infer<typeof RunWeekResponseSchema>;
