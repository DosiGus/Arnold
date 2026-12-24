/**
 * Missed units across changes of the plan: only what the plan of that day
 * really asked for counts, and nothing is claimed without a stored week.
 * Invented plans with units on Monday, Wednesday and Friday.
 */
import { describe, expect, it } from "vitest";
import { addDays } from "../src/analytics/period";
import type { WeekScaffold } from "../src/analytics/planner/types";
import { missedUnitsIn14 } from "../src/server/workout/missed-units";
import type { ArnoldDataset } from "../src/shared/arnold-schema-v1";

const TODAY = "2026-11-16"; // Monday; the window begins on 3 November.
const KEYS = ["a", "b", "c"];

const version = (
  id: string,
  family: string,
  since: string,
  planned = true,
) => ({
  plan_version_id: id,
  plan_family_id: family,
  status: "superseded",
  activated_at_utc: `${since}T08:00:00Z`,
  week_scaffold: planned
    ? {
        kind: "planned",
        bindings: Object.fromEntries(
          KEYS.map((k) => [`s:${k}`, `${k}-${family}`]),
        ),
      }
    : null,
});

type Version = ReturnType<typeof version>;

function missed(versions: Version[], done: string[] = []) {
  const active = versions.at(-1)!;
  const dataset = {
    plans: versions,
    planItems: versions.flatMap((v) =>
      KEYS.map((k) => ({
        plan_version_id: v.plan_version_id,
        session_id: `${k}-${v.plan_family_id}`,
        status: "active",
      })),
    ),
    workouts: done.map((date, i) => ({
      workout_id: `w${i}`,
      status: "completed",
      workout_date_local: date,
    })),
  } as unknown as ArnoldDataset;
  const weekOf = (v: { week_scaffold?: unknown }, monday: string) =>
    v.week_scaffold
      ? ({
          days: [0, 2, 4].map((offset, i) => ({
            date_local: addDays(monday, offset),
            skipped: false,
            strength: { session_key: KEYS[i] },
            runs: [],
          })),
        } as unknown as WeekScaffold)
      : null;
  return missedUnitsIn14(
    dataset,
    active as unknown as ArnoldDataset["plans"][number],
    TODAY,
    "Europe/Berlin",
    weekOf,
  );
}

describe("missed units over 14 days", () => {
  it("counts the closed weeks inside the window", () => {
    // Wed 4, Fri 6, Mon 9, Wed 11, Fri 13 November.
    expect(missed([version("v1", "f", "2026-10-05")])).toBe(5);
  });

  it("a unit done on another day of its week is done", () => {
    expect(
      missed(
        [version("v1", "f", "2026-10-05")],
        [
          "2026-11-03",
          "2026-11-05",
          "2026-11-07",
          "2026-11-10",
          "2026-11-12",
          "2026-11-15",
        ],
      ),
    ).toBe(0);
  });

  it("another plan within the window: only days after the switch", () => {
    // Switched on Wednesday 11: of the new plan only Friday 13 is left.
    expect(
      missed([
        version("v1", "old", "2026-10-05"),
        version("v2", "new", "2026-11-11"),
      ]),
    ).toBe(1);
  });

  it("a new version of the same plan does not count a week twice", () => {
    expect(
      missed([
        version("v1", "f", "2026-10-05"),
        version("v2", "f", "2026-11-11"),
      ]),
    ).toBe(5);
  });

  it("claims nothing without a stored week", () => {
    expect(missed([version("v1", "f", "2026-10-05", false)])).toBeNull();
  });
});
