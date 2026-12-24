/**
 * The lengths a planned run can be shortened to. Each run type has a least
 * length (`catalog.ts`) and structured ones move in whole repetitions, so the
 * engine itself is asked what each wish turns into. Pure.
 */
import { buildRunPrescription, type RunPlanInput } from "./prescription.js";

/** A run that can end at any minute is offered in steps of five. */
const STEP_MIN = 5;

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

export function shorterRunLengths(
  input: Omit<RunPlanInput, "minutes" | "meters" | "level">,
  planned_min: number,
): ShorterRunLengths {
  const at = (minutes: number) => {
    const plan = buildRunPrescription({ ...input, minutes });
    return plan.ok ? plan : null;
  };
  const found: ShorterRunLength[] = [];
  for (let ask = planned_min; ask >= 1; ask--) {
    const total = at(ask)?.summary.total_s ?? null;
    if (total === null) continue;
    const minutes = Math.round(total / 60);
    if (minutes >= planned_min) continue;
    const last = found.at(-1);
    if (last?.minutes !== minutes) found.push({ minutes, ask });
    // The nearest wish: usually the length itself, so nothing reads as adjusted.
    else if (Math.abs(ask - minutes) < Math.abs(last.ask - minutes))
      found[found.length - 1] = { minutes, ask };
  }
  const byMinute = found.some(
    (l, i) => i > 0 && found[i - 1]!.minutes - l.minutes === 1,
  );
  return {
    lengths: byMinute
      ? found.filter(
          (l, i) => l.minutes % STEP_MIN === 0 || i === found.length - 1,
        )
      : found,
    limit_reason: at(1)?.adjustments[0]?.reason ?? null,
  };
}
