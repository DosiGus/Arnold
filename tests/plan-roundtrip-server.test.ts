/**
 * W3-09d (ARN-WP, OR-73/OR-67/OR-79): round trip through the real plan
 * service with the fixture store. Fixed seeds, synthetic profiles only.
 * Varies wishes, split, supersets, equipment, time budget, fixed days and
 * the picks per slot (reviewer probes P1, P2, P5, P6, P15).
 */
import { describe, expect, it } from "vitest";
import { candidatesFor } from "../src/analytics/planner/candidates";
import type {
  IsoWeekday,
  PlannerProfile,
} from "../src/analytics/planner/types";
import { buildPlanFromPicks } from "../src/server/plan/build-from-picks";
import { buildStoredScaffold } from "../src/server/plan/scaffold";
import { harness } from "./fixtures/arnold-plan";
import { mulberry32 } from "./analytics-running-week-helpers";
import { p0 } from "./analytics-week-planner-fixtures";
import {
  SCAFFOLD_CATALOG as CATALOG,
  SCAFFOLD_DATASET as DATASET,
} from "./helpers/plan-scaffold";

const NOW = "2026-12-07T09:00:00Z"; // Monday
const DEFAULT_CASES = 600;
const PICK_PLANS = 260;
const PICK_ROUNDS = 5;

const pick = <T>(r: () => number, v: readonly T[]): T =>
  v[Math.floor(r() * v.length)]!;
const subset = <T>(r: () => number, v: readonly T[], n: number): T[] => {
  const pool = [...v];
  const out: T[] = [];
  while (out.length < n && pool.length)
    out.push(pool.splice(Math.floor(r() * pool.length), 1)[0]!);
  return out;
};
const DAYS: IsoWeekday[] = [1, 2, 3, 4, 5, 6, 7];
const EQUIPMENT_SETS: Array<{
  env: PlannerProfile["environment"];
  equipment: string[];
}> = [
  { env: "gym", equipment: [] },
  { env: "home", equipment: ["dumbbells"] },
  { env: "home", equipment: [] },
  { env: "outdoor", equipment: [] },
  {
    env: "mixed",
    equipment: ["dumbbells", "barbell", "bench", "pull_up_bar", "kettlebell"],
  },
  { env: "home", equipment: ["dumbbells", "bench", "resistance_bands"] },
];

function profileOf(seed: number): PlannerProfile {
  const r = mulberry32(seed);
  const days = pick(r, [2, 3, 3, 4, 4, 5, 6]);
  const fixed = r() < 0.4;
  const e = pick(r, EQUIPMENT_SETS);
  return p0({
    days_per_week: days,
    training_days: fixed ? subset(r, DAYS, days).sort((a, b) => a - b) : null,
    session_minutes: 20 + 5 * Math.floor(r() * 21), // 20..120
    split: pick(r, ["auto", "auto", "upper_lower", "full_body"] as const),
    supersets_allowed: r() < 0.5,
    environment: e.env,
    equipment: e.equipment,
    strength_level: pick(r, ["beginner", "intermediate", "advanced"] as const),
    primary_goal: pick(r, [
      "muscle_gain",
      "strength",
      "fat_loss",
      "general_fitness",
    ] as const),
    preferred_exercise_ids:
      r() < 0.4
        ? subset(r, CATALOG, 1 + Math.floor(r() * 3)).map((c) => c.exercise_id)
        : [],
  });
}

const blockCodes = (v: {
  findings?: readonly { code: string; class: string; status: string }[];
}) =>
  (v.findings ?? [])
    .filter(
      (f) =>
        f.class === "hard" ||
        (f.class === "overridable" && f.status === "open"),
    )
    .map((f) => f.code);

function scaffoldOf(profile: PlannerProfile) {
  const b = buildStoredScaffold({
    profile,
    mode: "onboarding",
    catalog: CATALOG,
    plan_start_local: NOW.slice(0, 10),
    now: new Date(NOW),
  });
  return b.status === "ok" ? b.scaffold : null;
}

type Scaffold = NonNullable<ReturnType<typeof scaffoldOf>>;
type Pick = { slot_id: string; exercise_id: string };

function randomPicks(scaffold: Scaffold, r: () => number): Pick[] {
  const used: Parameters<typeof candidatesFor>[3][number][] = [];
  const picks: Pick[] = [];
  for (const session of scaffold.template.sessions) {
    for (const slot of session.slots) {
      const c = candidatesFor(slot, scaffold.profile, CATALOG, used);
      if (c.length)
        picks.push({
          slot_id: slot.slot_id,
          exercise_id: c[Math.floor(r() * c.length)]!.exercise_id,
        });
    }
    for (const slot of session.slots)
      if (slot.runner_slot_type !== null) used.push(slot.runner_slot_type);
  }
  return picks;
}

const create = (
  h: ReturnType<typeof harness>,
  scaffold: Scaffold,
  picks: Pick[],
  id: string,
  dry: boolean,
) =>
  h.plans.createFromScaffold({
    request_id: id,
    scaffold,
    built: buildPlanFromPicks(scaffold, picks, CATALOG),
    overrides: [],
    origin: "ai_proposal",
    name: "Plan",
    dry_run: dry,
  });

const hist = (m: Map<string, number>, codes: Iterable<string>) => {
  for (const c of new Set(codes)) m.set(c, (m.get(c) ?? 0) + 1);
};
const sorted = (m: Map<string, number>) =>
  Object.fromEntries([...m.entries()].sort());

let pickResidual = new Map<string, number>();

describe("round trip through the server (W3-09d)", () => {
  it("default picks: storable, write = dry run = read, activatable", async () => {
    let plans = 0;
    let activated = 0;
    const residual = new Map<string, number>();
    const mismatch: string[] = [];
    for (let i = 0; i < DEFAULT_CASES; i++) {
      const scaffold = scaffoldOf(profileOf(910_000 + i * 13));
      if (!scaffold) continue;
      plans++;
      const h = harness("empty", { dataset: DATASET, planner: "v2", now: NOW });
      // own store for the dry run, so the id sequence matches the write
      const dry = await create(
        harness("empty", { dataset: DATASET, planner: "v2", now: NOW }),
        scaffold,
        [],
        `d-${i}`,
        true,
      );
      const res = await create(h, scaffold, [], `w-${i}`, false);
      if (!dry.ok || !res.ok) {
        hist(residual, [`write_failed:${res.error?.code ?? dry.error?.code}`]);
        continue;
      }
      const w = res.result!.validation!;
      hist(residual, blockCodes(w));
      const key = (v: typeof w) =>
        JSON.stringify([v.findings, v.valid, v.activatable, v.errors]);
      const pv = res.result!.plan!.version;
      const read = await h.plans.getPlan({
        plan_version_id: pv.plan_version_id,
      });
      const val = await h.plans.validate({
        plan_version_id: pv.plan_version_id,
      });
      if (key(dry.result!.validation!) !== key(w)) mismatch.push(`dry:${i}`);
      if (key(read.validation!) !== key(w)) mismatch.push(`get:${i}`);
      if (key(val) !== key(w)) mismatch.push(`val:${i}`);
      if (blockCodes(w).length === 0) {
        expect(w.activatable, `activatable ${i}`).toBe(true);
        const act = await h.write("activate_training_plan", {
          request_id: `a-${i}`,
          plan_version_id: pv.plan_version_id,
          expected_row_revision: pv.row_revision,
          confirmation: {
            plan_version_id: pv.plan_version_id,
            row_revision: pv.row_revision,
            confirmed: true,
          },
        });
        expect(act.error, `activate ${i}`).toBeNull();
        activated++;
      }
    }
    console.log(
      `default: ${plans} plans, ${activated} activated, residual`,
      sorted(residual),
    );
    expect(plans).toBeGreaterThanOrEqual(500);
    expect(mismatch).toEqual([]);
    expect(sorted(residual)).toEqual({});
    expect(activated).toBe(plans);
  }, 120_000);

  it("random picks from the offered candidates: no hard finding", async () => {
    let plans = 0;
    let sets = 0;
    const residual = new Map<string, number>();
    const mismatch: string[] = [];
    for (let i = 0; i < PICK_PLANS; i++) {
      const scaffold = scaffoldOf(profileOf(920_000 + i * 17));
      if (!scaffold) continue;
      plans++;
      const r = mulberry32(4242 + i);
      for (let k = 0; k < PICK_ROUNDS; k++) {
        const picks = randomPicks(scaffold, r);
        const h = harness("empty", {
          dataset: DATASET,
          planner: "v2",
          now: NOW,
        });
        sets++;
        const dry = await create(
          harness("empty", { dataset: DATASET, planner: "v2", now: NOW }),
          scaffold,
          picks,
          `pd-${i}-${k}`,
          true,
        );
        const res = await create(h, scaffold, picks, `pw-${i}-${k}`, false);
        if (!dry.ok || !res.ok) {
          hist(residual, [
            `write_failed:${res.error?.code ?? dry.error?.code}`,
          ]);
          continue;
        }
        const w = res.result!.validation!;
        hist(residual, blockCodes(w));
        const read = await h.plans.getPlan({
          plan_version_id: res.result!.plan!.version.plan_version_id,
        });
        const key = (v: typeof w) => JSON.stringify([v.findings, v.valid]);
        if (key(dry.result!.validation!) !== key(w))
          mismatch.push(`d${i}/${k}`);
        if (key(read.validation!) !== key(w)) mismatch.push(`g${i}/${k}`);
      }
    }
    console.log(
      `picks: ${plans} plans, ${sets} pick sets, residual`,
      sorted(residual),
    );
    expect(sets).toBeGreaterThanOrEqual(1000);
    expect(mismatch).toEqual([]);
    // Known residual (OR-79, W4-02): several long picks exceed the budget.
    expect(residual.get("time_budget_exceeded")).toBe(1);
    // Real bug (offered candidates, hard finding), see the test.fails below.
    expect(residual.get("leg_load_above_skeleton")).toBe(33);
    expect([...residual.keys()].sort()).toEqual([
      "leg_load_above_skeleton",
      "time_budget_exceeded",
    ]);
    pickResidual = residual;
  }, 120_000);

  // BUG (W3-09d): picks offered by candidatesFor can raise the leg load of
  // a day above the skeleton (hard finding). Flip to `it` once fixed.
  it.fails("random picks never raise leg_load_above_skeleton", () => {
    expect(pickResidual.get("leg_load_above_skeleton") ?? 0).toBe(0);
  });
});
