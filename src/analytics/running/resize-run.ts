/**
 * A planned run made shorter or longer as it is: level, rhythm, targets and a
 * faster finish stay, only repetitions or minutes of the main part change. It
 * works on the stored prescription, because the level a run was planned at is
 * not stored with it. The limits per run type are the catalog's. Pure.
 */
import {
  RUN_SEGMENT_KINDS,
  RUN_TYPES,
  type RunEnvironment,
  type RunPrescription,
  type RunSegmentTuple,
  type RunType,
} from "../../shared/run-contract.js";
import {
  CONTINUOUS_MINUTES,
  FARTLEK,
  HILLS,
  INTERVALS,
  REPETITIONS,
  RUN_TYPE_NAMES,
  RUN_WALK,
  STRIDES,
  TEMPO_MINUTES,
  THRESHOLD_INTERVALS,
  type ByExperience,
  type RunExperience,
  type Span,
} from "./catalog.js";
import { runSteps } from "./run-steps.js";

/** A long run keeps its faster finish only from this length on. */
const FAST_FINISH_MIN_TOTAL = 60;
/** The engine reminds of drinking on long runs from an hour on. */
const DRINK_FROM_S = 3600;
/** A run that can end at any minute is offered in steps of five. */
const STEP_MIN = 5;

const REPS: Partial<Record<RunType, ByExperience<Span>>> = {
  threshold_intervals: THRESHOLD_INTERVALS.reps,
  intervals: INTERVALS.reps,
  repetitions: REPETITIONS.reps,
  hills: HILLS.reps,
  fartlek: FARTLEK.reps,
};

/** What of a run can change: a number of repetitions or minutes. */
interface Handle {
  readonly unit: "repetitions" | "minutes";
  readonly now: number;
  readonly least: number;
  readonly most: number;
  /** Seconds one step more or less makes. */
  readonly step_s: number;
  readonly total_s: number;
  readonly at: (n: number) => RunPrescription;
}

const isWork = (s: RunSegmentTuple) => RUN_SEGMENT_KINDS[s[0]] === "work";

const withSeconds = (
  segments: readonly RunSegmentTuple[],
  index: number,
  seconds: number,
) =>
  segments.map((s, i): RunSegmentTuple =>
    i === index ? [s[0], s[1], seconds, s[3], s[4], s[5]] : s,
  );

/**
 * The limits around what is planned. A deload or return week plans below an
 * experienced runner's usual range: then a beginner's least counts, and the
 * planned run itself is never outside.
 */
const around = (
  now: number,
  limits: ByExperience<Span>,
  exp: RunExperience,
) => ({
  now,
  least:
    now > limits[exp].min
      ? limits[exp].min
      : Math.min(now, limits.beginner.min),
  most: Math.max(now, limits[exp].max),
});

/** Null for a run by distance, an open one, a test or an unknown shape. */
function handleOf(p: RunPrescription, exp: RunExperience): Handle | null {
  const type = RUN_TYPES[p.k]!;
  const segments = p.s;
  if (type === "test" || segments.some((s) => s[1] !== 1)) return null;
  const blocks = p.rp ?? [];
  if (blocks.length > 1) return null;
  const block = blocks[0];
  const block_s = block
    ? segments.slice(block[0], block[1] + 1).reduce((sum, s) => sum + s[2], 0)
    : 0;
  const total_s =
    segments.reduce((sum, s) => sum + s[2], 0) +
    (block ? block_s * (block[2] - 1) : 0);

  if (block && type !== "strides") {
    const at = (n: number): RunPrescription => ({
      ...p,
      rp: [[block[0], block[1], n]],
    });
    const reps = { unit: "repetitions", step_s: block_s, total_s, at } as const;
    const now = block[2];
    if (type === "run_walk") {
      const fixed = total_s - now * block_s;
      const fit = (minutes: number) => (minutes * 60 - fixed) / block_s;
      return {
        ...reps,
        now,
        least: Math.min(now, Math.max(3, Math.ceil(fit(RUN_WALK.min_minutes)))),
        most: Math.max(now, Math.floor(fit(RUN_WALK.max_minutes[exp]))),
      };
    }
    const limits = REPS[type];
    return limits ? { ...reps, ...around(now, limits, exp) } : null;
  }

  const minutes = { unit: "minutes", step_s: 60, total_s } as const;
  /** One segment takes the change, the others stay. */
  const segmentHandle = (
    index: number,
    limits: ByExperience<Span>,
    fixed_min = 0,
  ): Handle | null => {
    const planned = segments[index]!;
    if (!isWork(planned) || planned[2] % 60 !== 0) return null;
    return {
      ...minutes,
      ...around(planned[2] / 60 + fixed_min, limits, exp),
      at: (n) => ({
        ...p,
        s: withSeconds(segments, index, (n - fixed_min) * 60),
      }),
    };
  };
  if (type === "strides" && block)
    return block[0] === 1 ? segmentHandle(0, STRIDES.main_minutes) : null;
  if (type === "tempo")
    return segments.length === 3 ? segmentHandle(1, TEMPO_MINUTES) : null;
  if (type === "progression") {
    if (segments.length !== 3 || total_s % 60 !== 0) return null;
    return {
      ...minutes,
      ...around(total_s / 60, CONTINUOUS_MINUTES.progression.span, exp),
      at: (n) => {
        const third = Math.round((n * 60) / 3);
        const first = withSeconds(segments, 0, third);
        const second = withSeconds(first, 1, third);
        return { ...p, s: withSeconds(second, 2, n * 60 - 2 * third) };
      },
    };
  }
  if (
    type === "recovery" ||
    type === "base" ||
    type === "long" ||
    type === "free"
  ) {
    const limits = CONTINUOUS_MINUTES[type].span;
    const drinks = (handle: Handle | null): Handle | null =>
      handle && {
        ...handle,
        at: (n) => {
          const { dr: _dr, ...rest } = handle.at(n);
          return type === "long" && n * 60 >= DRINK_FROM_S
            ? { ...rest, dr: [60, 30] }
            : rest;
        },
      };
    if (segments.length === 1) return drinks(segmentHandle(0, limits));
    if (type !== "long" || segments.length !== 2 || segments[1]![2] % 60 !== 0)
      return null;
    const handle = drinks(segmentHandle(0, limits, segments[1]![2] / 60));
    return (
      handle && {
        ...handle,
        least: Math.min(
          handle.now,
          Math.max(handle.least, FAST_FINISH_MIN_TOTAL),
        ),
      }
    );
  }
  return null;
}

const totalAt = (h: Handle, n: number) => h.total_s + (n - h.now) * h.step_s;

/** The step a wish in minutes leads to, inside the limits. */
const stepFor = (h: Handle, wish_min: number) =>
  Math.min(
    h.most,
    Math.max(
      h.least,
      Math.round(h.now + (wish_min * 60 - h.total_s) / h.step_s),
    ),
  );

function limitText(h: Handle, type: RunType, end: "least" | "most"): string {
  const word = end === "least" ? "mindestens" : "höchstens";
  if (h.unit === "repetitions") return `${word} ${h[end]} Wiederholungen`;
  if (type === "tempo") return `${word} ${h[end]} Min. im schnellen Teil`;
  if (type === "strides") return `${word} ${h[end]} Min. im lockeren Teil`;
  return end === "least"
    ? "Mindestdauer dieser Laufart"
    : "Höchstdauer dieser Laufart";
}

export interface ResizedRun {
  readonly prescription: RunPrescription;
  readonly minutes: number;
  /** Why it is not the wished length, in German; null when it is. */
  readonly reason: string | null;
}

/** The run at the wished length; null when it cannot be changed in place. */
export function resizeRun(
  prescription: RunPrescription,
  experience: RunExperience,
  wish_min: number,
): ResizedRun | null {
  const h = handleOf(prescription, experience);
  if (!h) return null;
  const n = stepFor(h, wish_min);
  const total = totalAt(h, n);
  const type = RUN_TYPES[prescription.k]!;
  const off = total - wish_min * 60;
  return {
    prescription: h.at(n),
    minutes: Math.round(total / 60),
    reason:
      Math.abs(off) < (h.unit === "minutes" ? 60 : 120)
        ? null
        : n === h.least && off > 0
          ? `Kürzer geht dieser Lauf nicht (${limitText(h, type, "least")}).`
          : n === h.most && off < 0
            ? `Länger geht dieser Lauf nicht (${limitText(h, type, "most")}).`
            : "Arnold ändert die Dauer in ganzen Wiederholungen.",
  };
}

export interface ShorterRunLength {
  /** Whole minutes of the run as it is then stored and shown. */
  readonly minutes: number;
  /** The wish (`minutes` of `update_planned_run`) that leads there. */
  readonly ask: number;
}

export interface ShorterRunLengths {
  /** Longest first; empty when the run is at its least length. */
  readonly lengths: ShorterRunLength[];
  /** Why it does not get any shorter, in German; null when nothing says so. */
  readonly limit_reason: string | null;
}

/** What `resizeRun` makes of a run below its planned length. */
export function shorterRunLengths(
  prescription: RunPrescription,
  experience: RunExperience,
): ShorterRunLengths {
  const h = handleOf(prescription, experience);
  if (!h) return { lengths: [], limit_reason: null };
  const lengths: ShorterRunLength[] = [];
  for (let n = h.now - 1; n >= h.least; n--) {
    const minutes = Math.round(totalAt(h, n) / 60);
    const ask = [minutes, minutes - 1, minutes + 1].find(
      (wish) => stepFor(h, wish) === n,
    );
    if (
      ask !== undefined &&
      (h.unit === "repetitions" || minutes % STEP_MIN === 0 || n === h.least)
    )
      lengths.push({ minutes, ask });
  }
  return {
    lengths,
    limit_reason: limitText(h, RUN_TYPES[prescription.k]!, "least"),
  };
}

/**
 * The planned run in another place: lengths and repetitions stay, targets,
 * alarms and hint are the ones the engine gives there (`standard`, the same
 * run type at its usual length). Null when it has to be built anew, as a
 * distance on a treadmill.
 */
export function runInPlace(
  prescription: RunPrescription,
  standard: RunPrescription,
  environment: RunEnvironment,
): RunPrescription | null {
  if (environment === "treadmill" && prescription.s.some((s) => s[1] === 2))
    return null;
  const sameShape =
    prescription.s.length === standard.s.length &&
    prescription.s.every((s, i) => s[0] === standard.s[i]![0]);
  // A stored pace target is only replaced position by position.
  if (!sameShape && prescription.s.some((s) => s[3] === 2)) return null;
  const { a: _a, h: _h, ...rest } = prescription;
  const lo = standard.a?.lo;
  const warmupLonger = prescription.s[0]![2] - standard.s[0]![2];
  return {
    ...rest,
    e: standard.e,
    s: sameShape
      ? prescription.s.map((s, i): RunSegmentTuple => {
          const t = standard.s[i]!;
          return [s[0], s[1], s[2], t[3], t[4], t[5]];
        })
      : prescription.s,
    ...(standard.a
      ? {
          a: {
            ...standard.a,
            ...(lo
              ? { lo: [lo[0], lo[1], Math.max(0, lo[2] + warmupLonger), lo[3]] }
              : {}),
          },
        }
      : {}),
    ...(standard.h ? { h: standard.h } : {}),
  };
}

/** The first line of a run's explanation, for a prescription changed in place. */
export const runHeadline = (prescription: RunPrescription) =>
  `${RUN_TYPE_NAMES[RUN_TYPES[prescription.k]!]}: ${runSteps(prescription).join("; ")}.`;
