/**
 * The steps of a prescription in everyday German, for a run without a watch:
 * how long, how often, how hard it should feel, what comes between. Read off
 * the stored prescription, so every planned run has them. A pace or a heart
 * rate stands there only when it is prescribed as a number. Pure.
 */
import {
  RUN_DURATION_TYPES,
  RUN_SEGMENT_KINDS,
  RUN_TARGET_TYPES,
  RUN_TYPES,
  type RunPrescription,
  type RunSegmentTuple,
  type RunType,
} from "../../shared/run-contract.js";
import { formatPace } from "./vdot.js";

function lengthText([, type, value]: RunSegmentTuple): string {
  switch (RUN_DURATION_TYPES[type]) {
    case "seconds":
      if (value % 60 === 0) return `${value / 60} Min.`;
      return value < 120
        ? `${value} Sek.`
        : `${Math.floor(value / 60)}:${String(value % 60).padStart(2, "0")} Min.`;
    case "meters":
      return value < 1000
        ? `${value} m`
        : `${(value / 1000).toLocaleString("de-DE", { maximumFractionDigits: 2 })} km`;
    default:
      return "Offen";
  }
}

const EASY = "locker, du kannst dich unterhalten";
const HARD = "anstrengend, nur einzelne Wörter";
const VERY_HARD = "sehr anstrengend, aber kein Sprint";

/** How a work segment should feel, by its target. */
function effortText(segment: RunSegmentTuple, type: RunType): string {
  const high = segment[5];
  switch (RUN_TARGET_TYPES[segment[3]]) {
    case "hr_zone":
      return [
        "sehr locker, Reden geht mühelos",
        EASY,
        "zügig, nur kurze Sätze",
        HARD,
        VERY_HARD,
      ][high - 1]!;
    case "rpe":
      if (high <= 4) return EASY;
      if (high <= 7) return "zügig, aber nicht am Limit";
      return high === 8 ? HARD : VERY_HARD;
    case "pace":
      return type === "intervals" ? VERY_HARD : HARD;
    default:
      return type === "test"
        ? "so schnell, wie du es gleichmäßig schaffst"
        : "nach Gefühl";
  }
}

/** The prescribed pace or heart rate as a number; zones are no number. */
function targetText([, , , type, low, high]: RunSegmentTuple): string | null {
  switch (RUN_TARGET_TYPES[type]) {
    case "pace":
      return `Tempo ${formatPace(low)}–${formatPace(high)} /km`;
    case "hr_bpm":
      return `Puls ${low}–${high}`;
    default:
      return null;
  }
}

const BETWEEN: Partial<Record<RunType, string>> = {
  run_walk: "gehen",
  hills: "locker bergab traben",
  fartlek: "locker laufen",
  repetitions: "gehen oder traben",
  strides: "gehen oder traben",
};

function segmentText(
  segment: RunSegmentTuple,
  type: RunType,
  repeated: boolean,
): string {
  const length = lengthText(segment);
  switch (RUN_SEGMENT_KINDS[segment[0]]) {
    case "warmup":
      return `${length} ${type === "run_walk" ? "gehen" : "locker einlaufen"}`;
    case "cooldown":
      return `${length} locker auslaufen${type === "run_walk" ? " oder gehen" : ""}`;
    case "recovery":
      return `${length} ${BETWEEN[type] ?? "traben"}`;
    case "rest":
      return `${length} stehen`;
    default: {
      const verb =
        type === "hills"
          ? "bergauf laufen"
          : type === "strides" && repeated
            ? "schneller werden"
            : type === "intervals" || type === "repetitions"
              ? "schnell laufen"
              : "laufen";
      const feel = [effortText(segment, type), targetText(segment)]
        .filter(Boolean)
        .join("; ");
      return `${length} ${verb} (${feel})`;
    }
  }
}

/** One line per step, repeats as "4 × … , dazwischen …". */
export function runSteps(prescription: RunPrescription): string[] {
  const type = RUN_TYPES[prescription.k]!;
  const out: string[] = [];
  for (let i = 0; i < prescription.s.length; i++) {
    const block = (prescription.rp ?? []).find(([first]) => first === i);
    if (!block) {
      out.push(segmentText(prescription.s[i]!, type, false));
      continue;
    }
    const [first, last, count] = block;
    const parts = prescription.s
      .slice(first, last + 1)
      .map((segment) => segmentText(segment, type, true));
    out.push(
      `${count} × ${parts.length === 2 ? parts.join(", dazwischen ") : parts.join(", dann ")}`,
    );
    i = last;
  }
  return out;
}
