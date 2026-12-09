/**
 * Tester finding H3 (server part): a session moved to another day is either
 * taken over with that day, or refused with a clear German reason. The
 * findings the move causes come in plain German, without rule codes. Titles
 * with a weekday follow the move. Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import type { PlanValidationResult } from "../src/shared/plan-contract";
import { MIXED, proposedPlan, rid } from "./helpers/v2-proposal";

const SETUP = {
  ...MIXED,
  days_per_week: 4,
  training_days: ["mon", "tue", "wed", "fri"],
} as never;

const JARGON =
  /no_rest_day|RIR|Revision|Wochengerüst|Gerüst|Beinsätze|skeleton|_/;

async function setup() {
  const c = await proposedPlan(SETUP);
  const plan = async () => (await c.state()).plan!;
  const dayOf = async (id: string) =>
    [...(await plan()).sessions, ...((await plan()).run_sessions ?? [])].find(
      (s) => s.session_id === id,
    )?.preferred_weekday;
  const move = (session_id: string, preferred_weekday: number) =>
    c.edit([{ type: "set_session_weekday", session_id, preferred_weekday }]);
  const findings = async () => {
    const state = await c.state();
    return (state.plan_validation as PlanValidationResult | null)?.findings;
  };
  return { c, plan, dayOf, move, findings };
}

describe("moving a session to another day", () => {
  it("onto a run day, onto a day with other strength, onto a free day: taken over, with plain reasons", async () => {
    const { plan, dayOf, move, findings } = await setup();
    const strength = (await plan()).sessions[0]!;
    const runDays = (await plan()).run_sessions!.map(
      (r) => r.preferred_weekday,
    );
    expect(runDays.length).toBeGreaterThan(0);
    const otherStrengthDay = (await plan()).sessions[1]!.preferred_weekday!;
    for (const day of [runDays[0]!, otherStrengthDay, 4, 6, 7]) {
      const done = await move(strength.session_id, day);
      expect(done.ok, JSON.stringify(done.error)).toBe(true);
      expect(await dayOf(strength.session_id)).toBe(day);
      for (const f of (await findings()) ?? []) {
        expect(f.message_de, f.code).not.toMatch(JARGON);
        if (f.fix_hint_de) expect(f.fix_hint_de, f.code).not.toMatch(JARGON);
      }
    }
  });

  it("onto the day of a hard run with a heavy leg session: said in plain German", async () => {
    const { plan, move, findings } = await setup();
    const legs = (await plan()).sessions.find((s) =>
      s.session_name.startsWith("Unterkörper"),
    )!;
    const run = (await plan()).run_sessions![0]!;
    // The planned run follows a strength session; make it a stand-alone hard
    // run first so that the leg day can meet it.
    const edit = await move(run.session_id, 6);
    expect(edit.ok).toBe(true);
    const done = await move(legs.session_id, 6);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const texts = ((await findings()) ?? []).map((f) => f.message_de);
    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toMatch(JARGON);
  });

  it("onto the day of an own cardio session is refused with a reason", async () => {
    const { c, plan, dayOf } = await setup();
    const current = await plan();
    const strength = current.sessions[0]!;
    const taken = [...current.sessions, ...(current.run_sessions ?? [])].map(
      (s) => s.preferred_weekday,
    );
    const free = [1, 2, 3, 4, 5, 6, 7].find((d) => !taken.includes(d))!;
    const added = await c.edit([
      {
        type: "add_cardio_session",
        preferred_weekday: free,
        minutes: 30,
        intensity: "easy",
        modality: "bike",
      },
    ]);
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const before = await dayOf(strength.session_id);
    const done = await c.edit([
      {
        type: "set_session_weekday",
        session_id: strength.session_id,
        preferred_weekday: free,
      },
    ]);
    expect(done.ok).toBe(false);
    expect(done.error?.code).toBe("CARDIO_EDIT_INVALID");
    expect(done.error?.message).toContain("liegt schon die Cardio-Einheit");
    // Nothing moved.
    expect(await dayOf(strength.session_id)).toBe(before);
  });

  it("onto a day with mobility is taken over", async () => {
    const { c, plan, dayOf, move } = await setup();
    const added = await c.edit([
      {
        type: "add_mobility_session",
        kind: "session",
        session_name: "Beweglichkeit",
        minutes: 20,
        exercise_ids: [
          "mob_cat_cow",
          "mob_childs_pose",
          "mob_thread_needle",
          "mob_open_book",
          "mob_worlds_greatest",
          "mob_kneeling_hip_flexor",
          "mob_pigeon",
        ],
        weekdays: [6],
      },
    ]);
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const strength = (await plan()).sessions[0]!;
    const done = await move(strength.session_id, 6);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    expect(await dayOf(strength.session_id)).toBe(6);
  });

  it("mobility after strength takes its session's new day into its name", async () => {
    const { c, plan, move } = await setup();
    const strength = (await plan()).sessions[0]!;
    const day = strength.preferred_weekday!;
    const names = [
      "Montag",
      "Dienstag",
      "Mittwoch",
      "Donnerstag",
      "Freitag",
      "Samstag",
      "Sonntag",
    ];
    const added = await c.edit([
      {
        type: "add_mobility_session",
        kind: "session",
        session_name: `Mobility nach dem Krafttraining (${names[day - 1]})`,
        minutes: 15,
        exercise_ids: [
          "mob_cat_cow",
          "mob_childs_pose",
          "mob_thread_needle",
          "mob_open_book",
          "mob_worlds_greatest",
          "mob_kneeling_hip_flexor",
        ],
        placement: "after_strength",
        after_session_id: strength.session_id,
      },
    ]);
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const target = day === 7 ? 6 : 7;
    const done = await move(strength.session_id, target);
    expect(done.ok, JSON.stringify(done.error)).toBe(true);
    const routine = ((await plan()).mobility_sessions ?? []).find(
      (m) => m.after_session_id === strength.session_id,
    )!;
    expect(routine.session_name).toBe(
      `Mobility nach dem Krafttraining (${names[target - 1]})`,
    );
  });

  it("a title with a weekday goes along with the move", async () => {
    const { plan, move } = await setup();
    const named = (await plan()).sessions.find((s) =>
      /Montag|Dienstag|Mittwoch|Freitag/.test(s.session_name),
    );
    expect(named).toBeDefined();
    await move(named!.session_id, 7);
    const after = (await plan()).sessions.find(
      (s) => s.session_id === named!.session_id,
    )!;
    expect(after.session_name).toContain("Sonntag");
    expect(after.session_name).not.toMatch(/Montag|Dienstag|Mittwoch|Freitag/);
  });

  it("a request that names no session is refused with a reason", async () => {
    const { c } = await setup();
    const done = await c.edit([
      {
        type: "set_session_weekday",
        session_id: rid(),
        preferred_weekday: 3,
      },
    ]);
    expect(done.ok).toBe(false);
    expect(done.error?.message).toBeTruthy();
  });
});

/**
 * Tester finding 3 (round 2): no mobility name states a day the session is
 * not on, whichever way it moved: its strength session moved twice, its own
 * weekdays changed, two sessions traded days.
 */
describe("mobility names never state a wrong day", () => {
  const DAYS = [
    "Montag",
    "Dienstag",
    "Mittwoch",
    "Donnerstag",
    "Freitag",
    "Samstag",
    "Sonntag",
  ];
  const IDS = [
    "mob_cat_cow",
    "mob_childs_pose",
    "mob_thread_needle",
    "mob_open_book",
    "mob_worlds_greatest",
    "mob_kneeling_hip_flexor",
  ] as never[];
  const statedDay = (name: string) =>
    DAYS.findIndex((d) => name.includes(d)) + 1 || null;

  it("strength session moved twice (via a name collision): the name follows both moves", async () => {
    const { c, plan, move } = await setup();
    const [a, b] = (await plan()).sessions;
    const dayA = a!.preferred_weekday!;
    const dayB = b!.preferred_weekday!;
    const base = "Mobility nach dem Krafttraining";
    const added = await c.edit(
      [a!, b!].map((s) => ({
        type: "add_mobility_session" as const,
        kind: "session" as const,
        session_name: `${base} (${DAYS[s.preferred_weekday! - 1]})`,
        minutes: 15,
        exercise_ids: IDS,
        placement: "after_strength" as const,
        after_session_id: s.session_id,
      })),
    );
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const free = [1, 2, 3, 4, 5, 6, 7].find((d) => d !== dayA && d !== dayB)!;
    const mobilityOf = async (id: string) =>
      ((await plan()).mobility_sessions ?? []).find(
        (m) => m.after_session_id === id,
      )!;
    // First move: onto the other's day, where its name is taken.
    expect((await move(a!.session_id, dayB)).ok).toBe(true);
    expect(statedDay((await mobilityOf(a!.session_id)).session_name)).toBe(
      dayB,
    );
    // Second move: the old "..., zweite am <Tag>" must not stay behind.
    expect((await move(a!.session_id, free)).ok).toBe(true);
    const name = (await mobilityOf(a!.session_id)).session_name;
    expect(name).toBe(`${base} (${DAYS[free - 1]})`);
    expect((await mobilityOf(b!.session_id)).session_name).toBe(
      `${base} (${DAYS[dayB - 1]})`,
    );
  });

  it("own days changed or traded: the names follow", async () => {
    const { c, plan } = await setup();
    const make = (day: number) => ({
      type: "add_mobility_session" as const,
      kind: "session" as const,
      session_name: `Mobility-Einheit (${DAYS[day - 1]})`,
      minutes: 15,
      exercise_ids: IDS,
      weekdays: [day],
    });
    expect((await c.edit([make(2), make(6)])).ok).toBe(true);
    const own = async () => (await plan()).mobility_sessions ?? [];
    const first = (await own()).find((m) => m.weekdays.includes(2))!;
    const second = (await own()).find((m) => m.weekdays.includes(6))!;
    // Trade the days in one batch.
    const traded = await c.edit([
      {
        type: "update_mobility_session",
        session_id: first.session_id,
        weekdays: [6],
      },
      {
        type: "update_mobility_session",
        session_id: second.session_id,
        weekdays: [2],
      },
    ]);
    expect(traded.ok, JSON.stringify(traded.error)).toBe(true);
    for (const m of await own())
      expect(statedDay(m.session_name), m.session_name).toBe(m.weekdays[0]);
    // A plain change of one day.
    const moved = await c.edit([
      {
        type: "update_mobility_session",
        session_id: first.session_id,
        weekdays: [4],
      },
    ]);
    expect(moved.ok, JSON.stringify(moved.error)).toBe(true);
    const row = (await own()).find((m) => m.session_id === first.session_id)!;
    expect(row.session_name).toBe("Mobility-Einheit (Donnerstag)");
  });

  it("a name without a day stays as it is", async () => {
    const { c, plan } = await setup();
    const added = await c.edit([
      {
        type: "add_mobility_session",
        kind: "session",
        session_name: "Beweglichkeit",
        minutes: 15,
        exercise_ids: IDS,
        weekdays: [6],
      },
    ]);
    expect(added.ok, JSON.stringify(added.error)).toBe(true);
    const id = ((await plan()).mobility_sessions ?? []).find(
      (m) => m.session_name === "Beweglichkeit",
    )!.session_id;
    const done = await c.edit([
      { type: "update_mobility_session", session_id: id, weekdays: [3] },
    ]);
    expect(done.ok).toBe(true);
    expect(
      ((await plan()).mobility_sessions ?? []).some(
        (m) => m.session_name === "Beweglichkeit",
      ),
    ).toBe(true);
  });
});
