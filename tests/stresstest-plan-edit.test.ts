/**
 * Editing and showing the plan proposal: what the stress test of December 2026
 * found. Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import { cardWords } from "../src/shared/card-words";
import { starterExercise } from "../src/shared/exercise-starter-catalog";
import type { OnboardingBrief } from "../src/shared/onboarding-contract";
import { planChangeRows } from "../src/shared/plan-change-rows";
import { runCardName } from "../src/shared/run-card-text";
import { ArnoldCallError } from "../src/views/arnold-client";
import {
  cardGoalsOf,
  goalsWithoutExerciseOf,
  cardPlanFrom,
  doubleStrengthDaysOf,
  firstUnitNameOf,
  headCountsOf,
  loadNoteOf,
  proposalSessionsOf,
  warmupLineOf,
} from "../src/views/model/onboarding";
import { confirmBlockersOf } from "../src/views/model/plan-v2";
import { editErrorText } from "../src/views/onboarding/use-plan-edit";
import { setupErrorText } from "../src/views/onboarding/use-setup";
import { MIXED, proposedPlan, rid, STRENGTH } from "./helpers/v2-proposal";

type Proposal = Awaited<ReturnType<typeof proposedPlan>>;
const cardOf = async (c: Proposal) => {
  const s = await c.state();
  return {
    state: s,
    plan: cardPlanFrom(s.plan, s.plan_insights, s.load_estimates)!,
  };
};
const move = (c: Proposal, session_id: string, preferred_weekday: number) =>
  c.edit([{ type: "set_session_weekday", session_id, preferred_weekday }]);

describe("4: the card after a session moved", () => {
  it("moves the weekday in the name and keeps names unique", async () => {
    // Two sessions of one template carry their weekday in the name.
    const c = await proposedPlan({
      ...STRENGTH,
      days_per_week: 4,
      training_days: ["mon", "tue", "thu", "fri"],
    });
    const before = (await c.state()).plan!.sessions;
    const named = before.find((s) => s.session_name.endsWith(" Montag"))!;
    expect((await move(c, named.session_id, 6)).ok).toBe(true);
    const after = (await c.state()).plan!.sessions;
    expect(
      after.find((s) => s.session_id === named.session_id)!.session_name,
    ).toBe(named.session_name.replace(/Montag$/, "Samstag"));
    const names = after.map((s) => s.session_name);
    expect(new Set(names).size).toBe(names.length);
  });

  it("counts two sessions on one day twice, warns, and shows both", async () => {
    const c = await proposedPlan(STRENGTH);
    const [first, second] = (await c.state()).plan!.sessions;
    expect(
      (await move(c, second!.session_id, first!.preferred_weekday!)).ok,
    ).toBe(true);
    const { state, plan } = await cardOf(c);
    expect(headCountsOf(plan)).toEqual({
      strength: 3,
      runs: 0,
      unitsDiffer: true,
    });
    expect(state.plan_insights!.week[0]!.kinds).toEqual([
      "strength",
      "strength",
    ]);
    expect(doubleStrengthDaysOf(plan)).toEqual([1]);
    expect(plan.why![0]).toMatch(/^3 Krafteinheiten pro Woche/);
  });

  it("names the earliest unit as the first and follows the plan's days", async () => {
    const c = await proposedPlan(STRENGTH);
    const before = await cardOf(c);
    const [first, second] = before.state.plan!.sessions;
    // The first row of the list moves to the end of the week.
    expect((await move(c, first!.session_id, 6)).ok).toBe(true);
    const { state, plan } = await cardOf(c);
    expect(plan.summary!.firstWeekday).toBe(second!.preferred_weekday);
    expect(firstUnitNameOf(plan)).toBe(second!.session_name);
    // Minutes sit where the sessions are now.
    expect(plan.summary!.minutesPerSession).not.toBeNull();
    expect(state.plan_insights!.week[0]!.minutes).toBeNull();
    expect(state.plan_insights!.week[5]!.minutes).toBe(
      before.state.plan_insights!.week[0]!.minutes,
    );
    expect(plan.why![0]).toContain(
      `je etwa ${plan.summary!.minutesPerSession} Minuten`,
    );
    // The sentence names the heavy leg days the card has, no others.
    const heavy = state.plan_insights!.week.filter(
      (d) => d.leg_load === "heavy",
    );
    expect(plan.why![0].includes("Montag")).toBe(
      heavy.some((d) => d.weekday === 1),
    );
  });

  it("drops the removed exercises from the minutes", async () => {
    const c = await proposedPlan(STRENGTH);
    const before = (await c.state()).plan_insights!.week[0]!.minutes!;
    const session = (await c.state()).plan!.sessions[0]!;
    const removed = await c.edit(
      session.exercises.slice(2).map((e) => ({
        type: "remove_plan_exercise" as const,
        plan_item_id: e.plan_item_id,
      })),
    );
    expect(removed.ok).toBe(true);
    expect((await c.state()).plan_insights!.week[0]!.minutes!).toBeLessThan(
      before,
    );
  });
});

describe("7: texts and figures of the card agree", () => {
  const rowsOf = (state: Awaited<ReturnType<Proposal["state"]>>) =>
    state.plan_insights!.weekly_sets;

  it("shows no group in range that the check calls too low", async () => {
    // A beginner on two short days: the legs stay below the usual frame.
    const c = await proposedPlan({
      ...STRENGTH,
      experience: "beginner",
      days_per_week: 2,
      training_days: ["mon", "thu"],
    });
    const state = await c.state();
    const low = state.plan_validation!.findings!.filter((f) =>
      ["volume_below_range", "weekly_sets_below_minimum"].includes(f.code),
    );
    expect(low.length).toBeGreaterThan(0);
    for (const f of low) {
      const row = rowsOf(state).find(
        (r) => r.muscle_group === f.scope.muscle_group,
      )!;
      expect(row.sets).toBeLessThan(row.min!);
    }
    expect(rowsOf(state).map((r) => r.label)).toContain("Beine hinten");
  });

  it("shows a low group against a real frame, never a single figure", async () => {
    const c = await proposedPlan({ ...STRENGTH, experience: "advanced" });
    const state = await c.state();
    const rows = rowsOf(state);
    const low = state.plan_validation!.findings!.filter(
      (f) => f.code === "volume_below_range",
    );
    expect(low.length).toBeGreaterThan(0);
    for (const row of rows.filter((r) => r.min !== null))
      expect(row.max!, row.label).toBeGreaterThan(row.min!);
    for (const f of low) {
      const row = rows.find((r) => r.muscle_group === f.scope.muscle_group)!;
      expect(row.sets).toBeLessThan(row.min!);
    }
  });

  it("lists a chosen focus and claims a range only when every group is in it", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      focus_muscle_groups: ["arms", "core"],
    });
    const state = await c.state();
    expect(rowsOf(state).map((r) => r.label)).toEqual(
      expect.arrayContaining(["Arme", "Bauch"]),
    );
    const inRange = rowsOf(state).every(
      (r) =>
        (r.min === null || r.sets >= r.min) &&
        (r.max === null || r.sets <= r.max),
    );
    expect(state.plan_insights!.why_de![1]).not.toContain("mitten in");
    expect(state.plan_insights!.why_de![1].includes("guter Bereich")).toBe(
      inRange,
    );
  });

  it("counts a day with mobility only as a rest day in the text too", async () => {
    const c = await proposedPlan(STRENGTH);
    const added = await c.edit([
      {
        type: "add_mobility_session",
        session_name: "Mobility am Samstag",
        kind: "session",
        minutes: 15,
        placement: "own_day",
        weekdays: [6],
        exercise_ids: [
          "mob_hip_circles",
          "mob_leg_swing_front",
          "mob_leg_swing_side",
          "mob_standing_cat_cow",
          "mob_standing_rotation",
        ],
      },
    ]);
    expect(added.ok).toBe(true);
    const state = await c.state();
    expect(state.plan_insights!.week[5]!.kinds).toEqual(["mobility"]);
    expect(state.plan_insights!.summary!.rest_weekdays).toEqual([2, 4, 6, 7]);
    expect(state.plan_insights!.why_de![0]).toContain("dazu 4 Ruhetage");
  });
});

describe("17: switching between repetitions and a hold", () => {
  it("counts a hold in seconds and gives repetitions back afterwards", async () => {
    const c = await proposedPlan(STRENGTH);
    const item = async () =>
      (await c.state()).plan!.sessions[0]!.exercises.filter(
        (e) => e.status === "active",
      );
    const before = (await item()).find((e) => e.exercise_role === "accessory")!;
    const swap = async (plan_item_id: string, new_exercise_id: string) => {
      const res = await c.edit([
        { type: "replace_plan_exercise", plan_item_id, new_exercise_id },
      ]);
      expect(res.ok).toBe(true);
      return (await item()).find((e) => e.exercise_id === new_exercise_id)!;
    };

    const held = await swap(before.plan_item_id, "plank");
    expect(held).toMatchObject({ rep_min: null, rep_max: null });
    expect(held.target_seconds).toBeGreaterThan(0);

    const back = await swap(held.plan_item_id, before.exercise_id);
    expect(back.target_seconds ?? null).toBeNull();
    expect(back.rep_min).toBeGreaterThan(0);
    expect(back.rep_max).toBeGreaterThanOrEqual(back.rep_min!);
  });
});

describe("11: swapping the exercise a goal hangs on", () => {
  it("says which goal is gone, keeps the figure and asks for the lift again", async () => {
    const c = await proposedPlan({
      ...STRENGTH,
      known_loads: { "bench-press": { kg: 70, reps: 8 } },
    });
    const view = async () => {
      const { state, plan } = await cardOf(c);
      return {
        goals: cardGoalsOf(state, plan, "2026-12-03").map((g) => g.label),
        missing: goalsWithoutExerciseOf(state, plan, "2026-12-03"),
        state,
      };
    };
    const before = await view();
    expect(before.goals).toContain("Bankdrücken");
    expect(before.missing).toEqual([]);

    const items = before.state.plan!.sessions.flatMap((s) =>
      s.exercises.filter(
        (e) => e.status === "active" && e.exercise_id === "bench-press",
      ),
    );
    const swapped = await c.edit(
      items.map((e) => ({
        type: "replace_plan_exercise" as const,
        plan_item_id: e.plan_item_id,
        new_exercise_id: "dumbbell-bench-press",
      })),
    );
    expect(swapped.ok).toBe(true);
    const after = await view();
    expect(after.goals).not.toContain("Bankdrücken");
    expect(after.missing).toEqual(["Bankdrücken"]);

    await c.service.requestPlanProposal({ request_id: rid() });
    const brief = (await c.service.getBrief({})) as OnboardingBrief;
    expect(brief.constraints.join(" ")).toMatch(
      /seine Ziele: Bankdrücken[^.]*\. Wo sie unter den candidates stehen/,
    );
  });
});

describe("small things: the warm-up line after a reorder", () => {
  it("says 'vor' when the ramped exercise no longer starts", () => {
    const warmup = {
      general_minutes: 5 as const,
      plan_item_id: "bench",
      exercise_name: "Bankdrücken",
      sets: [{ reps: 8, load_kg: 35 }],
      note: null,
    };
    expect(warmupLineOf(warmup, "bench")).toBe(
      "Aufwärmen: 5 Min. locker, dann Bankdrücken 8 × 35 kg",
    );
    expect(warmupLineOf(warmup, "curl")).toBe(
      "Aufwärmen: 5 Min. locker. Vor Bankdrücken: 8 × 35 kg",
    );
  });
});

describe("small things: run names in chat and card", () => {
  it("gives the chat the card's names, also with a weekday", async () => {
    expect(runCardName("Fahrtspiel", "fartlek")).toBe("Tempowechsellauf");
    expect(runCardName("Grundlage (Mittwoch)", "base")).toBe(
      "Lockerer Dauerlauf (Mittwoch)",
    );
    expect(runCardName("Grundlage am See", "base")).toBe("Grundlage am See");

    const c = await proposedPlan(MIXED);
    const card = (await cardOf(c)).plan.days.filter((d) => d.kind === "run");
    expect(card.map((d) => d.name)).toEqual(
      expect.arrayContaining([expect.stringMatching(/^Lockerer Dauerlauf/)]),
    );
    await c.service.requestPlanProposal({ request_id: rid() });
    const brief = (await c.service.getBrief({})) as OnboardingBrief;
    expect(brief.constraints.join(" ")).toContain("base = Lockerer Dauerlauf");
  });
});

describe("19: the day of an own cardio session", () => {
  it("is no rest day, and a refused move onto it says why", async () => {
    // Fat loss next to strength; the cardio unit is added by an edit.
    const c = await proposedPlan(STRENGTH);
    const added = await c.edit([
      {
        type: "add_cardio_session",
        session_name: "Cardio: Rad, locker",
        preferred_weekday: 6,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
      },
    ]);
    expect(added.ok).toBe(true);
    const { state, plan } = await cardOf(c);
    expect(plan.summary!.restWeekdays).not.toContain(6);
    expect(state.plan_insights!.summary!.rest_weekdays).toEqual([2, 4, 7]);

    const refused = await move(c, state.plan!.sessions[0]!.session_id, 6);
    expect(refused.ok).toBe(false);
    expect(
      editErrorText(
        new ArnoldCallError(
          "update_plan_draft",
          refused.error!.code,
          refused.error!.message,
        ),
      ),
    ).toBe("An diesem Tag liegt schon dein Cardio. Wähle einen anderen Tag.");
  });
});

describe("10: a combined run and its strength session after a move", () => {
  const combined = async () => {
    const c = await proposedPlan(MIXED);
    const plan = (await c.state()).plan!;
    const run = plan.run_sessions!.find(
      (r) => r.placement === "after_strength",
    )!;
    return { c, plan, run };
  };
  const runNow = async (c: Proposal, id: string) =>
    (await c.state()).plan!.run_sessions!.find((r) => r.session_id === id)!;

  it("goes along when the session moves", async () => {
    const { c, run } = await combined();
    expect((await move(c, run.after_session_id!, 4)).ok).toBe(true);
    const now = await runNow(c, run.session_id);
    expect(now).toMatchObject({
      placement: "after_strength",
      after_session_id: run.after_session_id,
      preferred_weekday: 4,
    });
    expect(now.session_name).not.toMatch(/Mittwoch|Freitag/);
  });

  it("follows the session of its new day, or stands on its own", async () => {
    const { c, plan, run } = await combined();
    const other = plan.sessions.find(
      (s) =>
        s.session_id !== run.after_session_id &&
        !plan.run_sessions!.some((r) => r.after_session_id === s.session_id),
    )!;
    await move(c, run.session_id, other.preferred_weekday!);
    expect(await runNow(c, run.session_id)).toMatchObject({
      placement: "after_strength",
      after_session_id: other.session_id,
    });
    await move(c, run.session_id, 6);
    const alone = await runNow(c, run.session_id);
    expect(alone).toMatchObject({
      placement: "own_day",
      preferred_weekday: 6,
    });
    expect(alone.after_session_id).toBeUndefined();
  });
});

describe("9: a change that makes the plan unconfirmable", () => {
  it("says why beside the button, without a tool name anywhere", async () => {
    const c = await proposedPlan(MIXED);
    const before = await c.state();
    expect(confirmBlockersOf(before.plan_validation)).toEqual([]);

    // Runs on every free day leave no rest day.
    const moved = await c.edit(
      before.plan_insights!.summary!.rest_weekdays.map((preferred_weekday) => ({
        type: "add_run_session" as const,
        session_name: `Lauf ${"abcdefg"[preferred_weekday - 1]}`,
        run_type: "base" as const,
        preferred_weekday,
      })),
    );
    expect(moved.ok).toBe(true);

    const state = await c.state();
    const lines = confirmBlockersOf(state.plan_validation);
    expect(lines.join(" ")).toContain(
      "Jede Woche braucht mindestens einen Ruhetag. Nimm eine Einheit heraus",
    );

    const refused = await c.service.confirmPlan({
      request_id: rid(),
      expected_revision: state.session.revision,
      confirmation: {
        plan_version_id: state.plan!.plan_version_id,
        row_revision: state.plan!.row_revision,
        confirmed: true,
      },
    });
    expect(refused.ok).toBe(false);
    const shown = setupErrorText(
      new ArnoldCallError(
        "confirm_onboarding_plan",
        refused.error!.code,
        refused.error!.message,
      ),
    );
    expect(shown).toContain("mindestens einen Ruhetag");
    expect([shown, ...lines].join(" ")).not.toMatch(
      /[a-z]+_[a-z]+|PLAN_|overrides/,
    );
  });
});

describe("Kleinkram: no jargon on the card", () => {
  it("puts ChatGPT's explanation into everyday words", () => {
    expect(cardWords("Alle Sätze mit RIR 2, Grundübungen mit RIR 1-2.")).toBe(
      "Alle Sätze mit 2 Wiederholungen in Reserve, Grundübungen mit 1 bis 2 Wiederholungen in Reserve.",
    );
    expect(cardWords("Ein Tag bleibt frei (no_rest_day).")).toBe(
      "Ein Tag bleibt frei.",
    );
    expect(cardWords("Regel no_rest_day gilt.")).toBe(
      "Regel „Jede Woche braucht mindestens einen Ruhetag“ gilt.",
    );
    expect(cardWords("Angepasst (Revision 2 -> 12).")).toBe("Angepasst.");
  });

  it("names an exception by its rule, not by code or id", () => {
    expect(
      planChangeRows([
        {
          kind: "override_recorded",
          label: "Ausnahme aufgenommen (no_rest_day)",
          session_id: null,
          session_name: null,
          plan_item_id: null,
          exercise_id: null,
          exercise_name: null,
          field: "no_rest_day",
          before: null,
          after: "weekday=3",
        },
      ])[0],
    ).toMatchObject({
      before: "nicht dabei",
      after: "Jede Woche braucht mindestens einen Ruhetag.",
    });
  });

  it("says a changed plan needs a new yes without revision numbers", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const confirmed = await c.service.confirmPlan({
      request_id: rid(),
      confirmation: {
        plan_version_id: state.plan!.plan_version_id,
        row_revision: state.plan!.row_revision,
        confirmed: true,
      },
      finish_later: true,
    });
    expect(confirmed.ok, JSON.stringify(confirmed.error)).toBe(true);
    const renamed = await c.edit([
      {
        type: "rename_session",
        session_id: state.plan!.sessions[0]!.session_id,
        session_name: "Anders",
      },
    ]);
    expect(renamed.ok, JSON.stringify(renamed.error)).toBe(true);
    const { handoff } = await c.service.prepareSetupHandoff({});
    expect(handoff.blocked_reason).toContain("Revision");
    expect(
      setupErrorText(
        new ArnoldCallError(
          "finish_arnold_setup",
          "HANDOFF_SUPERSEDED",
          handoff.blocked_reason!,
        ),
      ),
    ).toBe(
      "Der Plan wurde nach der Bestätigung geändert. Bitte erneut prüfen und bestätigen.",
    );
  });
});

describe("N2: swaps with mixed places", () => {
  it("offers only what the check accepts at the day's place", async () => {
    // Enough at home for every movement, so both places stay in play.
    const OWNED = ["dumbbells", "bench", "pull_up_bar"] as const;
    const c = await proposedPlan({
      ...STRENGTH,
      environment: "mixed",
      places: ["gym", "home"],
      equipment: [...OWNED],
    });
    const blocked = async () =>
      (await c.state()).plan_validation!.findings!.filter(
        (f) => f.code === "equipment_impossible",
      ).length;
    expect(await blocked()).toBe(0);
    const items = (await c.state()).plan!.sessions.flatMap((s) => s.exercises);
    let swapped = 0;
    for (const item of items) {
      const { alternatives } = await c.service.exerciseAlternatives({
        plan_item_id: item.plan_item_id,
      });
      // Nothing offered may need a device that is missing at home.
      for (const a of alternatives)
        for (const need of starterExercise(a.exercise_id)!.needs)
          expect(OWNED, a.exercise_id).toContain(need);
      if (!alternatives.length || swapped) continue;
      const done = await c.edit([
        {
          type: "replace_plan_exercise",
          plan_item_id: item.plan_item_id,
          new_exercise_id: alternatives[0]!.exercise_id,
        },
      ]);
      expect(done.ok).toBe(true);
      expect(await blocked()).toBe(0);
      swapped += 1;
    }
    expect(swapped).toBe(1);
  });
});

describe("N4: what the planner left out is said on the proposal", () => {
  const limitsOf = async (training: Parameters<typeof proposedPlan>[0]) => {
    const { plan, state } = await cardOf(await proposedPlan(training));
    expect(plan.limits).toEqual(state.plan_insights!.limits_de);
    return plan.limits ?? [];
  };

  it("says nothing when the plan has everything", async () => {
    // 90 minutes: every muscle group reaches its range (at 60 the line on
    // the training time is said, 23.12.2026).
    expect(await limitsOf({ ...STRENGTH, session_minutes: 90 })).toEqual([]);
  });

  it("names a missing movement at home without equipment", async () => {
    const lines = await limitsOf({
      ...STRENGTH,
      environment: "home",
      equipment: [],
    });
    expect(lines.join(" ")).toContain("Rudern");
    expect(lines.join(" ")).toContain("keine passende Übung");
  });

  it("names more days than advised for a start and fewer runs, without codes", async () => {
    const days = await limitsOf({
      ...STRENGTH,
      experience: "beginner",
      days_per_week: 5,
      training_days: ["mon", "tue", "wed", "thu", "fri"],
    });
    expect(days.join(" ")).toContain("Deine 5 bleiben im Plan");
    const runs = await limitsOf({
      ...MIXED,
      days_per_week: 1,
      training_days: ["mon"],
      run_placement: "combine",
    });
    expect(runs.join(" ")).toContain("Du wolltest 2 Läufe pro Woche");
    expect([...days, ...runs].join(" ")).not.toMatch(/[a-z]_[a-z]/);
  });
});

describe("N7: the note under a position without a start weight", () => {
  it("names the user's answers only when there are some", () => {
    expect(loadNoteOf(20, "total", true)).toContain("als deine Angaben");
    expect(loadNoteOf(20, "total", false)).not.toContain("deine Angaben");
    expect(loadNoteOf(20, "total", false)).toContain("Ohne Angaben");
  });

  it("knows from the profile whether anything about the body is stored", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const sessions = state.proposal!.sessions.map((s) => ({
      ...s,
      exercises: s.exercises.map((e) => ({ ...e, lightest_kg: 20 })),
    }));
    const noteOf = (person: typeof state.session.profile.person) =>
      [
        ...proposalSessionsOf({
          ...state,
          session: {
            ...state.session,
            profile: { ...state.session.profile, person },
          },
          proposal: { ...state.proposal!, sessions },
        }).values(),
      ][0]!.rows[0]!.loadNote;
    expect(noteOf({})).toContain("Ohne Angaben");
    expect(noteOf({ body_weight_kg: 60 })).toContain("als deine Angaben");
  });
});
