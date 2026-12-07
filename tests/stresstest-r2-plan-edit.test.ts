/**
 * Editing the plan proposal: what the second click test found (U5 moving back
 * and forth, U11 hold exercises). Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import { runCardName } from "../src/shared/run-card-text";
import {
  cardPlanFrom,
  doubleRunDaysOf,
  holdSecondsOf,
  proposalSessionsOf,
} from "../src/views/model/onboarding";
import { MIXED, proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const FOUR_DAYS = {
  ...MIXED,
  days_per_week: 4,
  training_days: ["mon", "tue", "wed", "fri"] as const,
};

async function setup() {
  const c = await proposedPlan({
    ...FOUR_DAYS,
    training_days: [...FOUR_DAYS.training_days],
  });
  const plan = async () => (await c.state()).plan!;
  const move = async (session_id: string, preferred_weekday: number) => {
    const done = await c.edit([
      { type: "set_session_weekday", session_id, preferred_weekday },
    ]);
    expect(done.ok).toBe(true);
  };
  const names = async () => {
    const p = await plan();
    return [...p.sessions, ...p.run_sessions!].map((s) => s.session_name);
  };
  return { c, plan, move, names };
}

describe("U5: runs and names after moving back and forth", () => {
  it("lets a loosened run follow strength again", async () => {
    const { plan, move, names } = await setup();
    const before = await names();
    const run = (await plan()).run_sessions![0]!;
    const anchor = run.after_session_id!;
    await move(run.session_id, 6);
    expect((await plan()).run_sessions![0]!.placement).toBe("own_day");
    await move(run.session_id, run.preferred_weekday!);
    const back = (await plan()).run_sessions![0]!;
    expect(back.placement).toBe("after_strength");
    expect(back.after_session_id).toBe(anchor);
    // So the session takes it along again, and back.
    await move(anchor, 4);
    expect((await plan()).run_sessions![0]!.preferred_weekday).toBe(4);
    await move(anchor, run.preferred_weekday!);
    expect(await names()).toEqual(before);
  });

  it("keeps one run per day and plain names after two sessions swapped", async () => {
    const { c, plan, move, names } = await setup();
    const [, tue, , fri] = (await plan()).sessions;
    await move(tue!.session_id, 5);
    const s = await c.state();
    const card = cardPlanFrom(s.plan, s.plan_insights, s.load_estimates)!;
    expect(doubleRunDaysOf(card)).toEqual([5]);
    // Two of a kind on one day: the second says so.
    expect(await names()).toContain("Oberkörper, zweite am Freitag");

    await move(fri!.session_id, 2);
    expect(
      (await plan()).run_sessions!.map((r) => r.preferred_weekday).sort(),
    ).toEqual([2, 5]);
    // Alone on its day again, no name says "zweite" or an old day.
    expect(await names()).toEqual([
      "Unterkörper Montag",
      "Oberkörper Freitag",
      "Unterkörper Mittwoch",
      "Oberkörper Dienstag",
      "Grundlage (Freitag)",
      "Grundlage (Dienstag)",
    ]);
  });

  it("keeps the brackets of a run that was second on a day", async () => {
    const { plan, move } = await setup();
    const [a, b] = (await plan()).run_sessions!;
    await move(a!.session_id, b!.preferred_weekday!);
    await move(a!.session_id, 4);
    const moved = (await plan()).run_sessions!.find(
      (r) => r.session_id === a!.session_id,
    )!;
    expect(moved.session_name).toBe("Grundlage (Donnerstag)");
    expect(runCardName(moved.session_name, "base")).toBe(
      "Lockerer Dauerlauf (Donnerstag)",
    );
    // Drafts moved before this fix.
    expect(runCardName("Grundlage Freitag", "base")).toBe(
      "Lockerer Dauerlauf (Freitag)",
    );
  });
});

describe("U11: sets and seconds of a hold exercise", () => {
  it("are offered on the row and stored", async () => {
    const c = await proposedPlan(STRENGTH);
    const [item] = (await c.state()).plan!.sessions[0]!.exercises;
    const swapped = await c.edit([
      {
        type: "replace_plan_exercise",
        plan_item_id: item!.plan_item_id,
        new_exercise_id: "side-plank",
      },
    ]);
    expect(swapped.ok).toBe(true);
    const row = async () =>
      [...proposalSessionsOf(await c.state()).values()]
        .flatMap((s) => s.rows)
        .find((r) => r.hold)!;
    const held = await row();
    expect(held.seconds).toBeGreaterThan(0);
    expect(holdSecondsOf(47)).toContain(47);

    const stored = await c.edit([
      {
        type: "update_plan_exercise_targets",
        plan_item_id: held.id,
        targets: { target_sets: 2, target_seconds: 45 },
      },
    ]);
    expect(stored.ok).toBe(true);
    expect(await row()).toMatchObject({ sets: 2, seconds: 45 });
  });
});
