/**
 * The exercise rows and the day field of the plan, in the setup and on the
 * plan screen: add and remove, the searchable list with usual exercises
 * first, the day field, and the texts. Synthetic data only.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { similarExercises } from "../src/shared/exercise-alternatives";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import {
  candidatesOf,
  newExerciseTargets,
  searchChoices,
  suggestedChoices,
} from "../src/views/model/exercise-choice";
import {
  cardPlanFrom,
  dayChoiceOf,
  goalsWithoutExerciseOf,
  proposalSessionsOf,
  weekUnitsOf,
} from "../src/views/model/onboarding";
import { broughtHints } from "../src/views/model/plan-v2";
import {
  ExerciseChooser,
  ProposalExercises,
  type OpenPanel,
} from "../src/views/onboarding/proposal-exercises";
import { DayPicker } from "../src/views/onboarding/proposal-week";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import type { PlanValidationResult } from "../src/shared/plan-contract";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));

const noop = () => {};
const editor = {
  pending: false,
  error: null,
  clearError: noop,
  edit: async () => true,
};
const ids = (list: readonly { exercise_id: string }[]) =>
  list.map((e) => e.exercise_id);
const before = (list: string[], a: string, b: string) => {
  expect(list).toContain(a);
  if (list.includes(b)) expect(list.indexOf(a)).toBeLessThan(list.indexOf(b));
};

describe("swap list: closest muscles, then usual ones (G2)", () => {
  it("puts the usual lift before the rare one of the same muscles", () => {
    before(ids(similarExercises("deadlift")), "romanian-deadlift", "rack-pull");
    expect(ids(similarExercises("barbell-row"))[0]).toBe("one-arm-row");
    expect(ids(similarExercises("pendlay-row"))).toContain("barbell-row");
  });

  it("keeps the closest muscles before the more usual lift", () => {
    const list = ids(similarExercises("hip-thrust"));
    expect(list).toContain("glute-bridge");
    before(list, "glute-bridge", "romanian-deadlift");
  });
});

/** The server's offer of these catalog exercises, as the card reads it. */
const offerOf = (exerciseIds: readonly string[]) =>
  candidatesOf(exerciseIds.map((exercise_id) => ({ exercise_id })));
const EVERYTHING = offerOf(STARTER_EXERCISES.map((e) => e.exercise_id));

describe("searching the offered exercises (G2)", () => {
  it("finds by name and leads with the usual ones", () => {
    const rows = ids(searchChoices("rudern", EVERYTHING, new Set()));
    expect(rows[0]).toBe("barbell-row");
    before(rows, "seated-cable-row", "meadows-row");
    expect(searchChoices("  ", EVERYTHING, new Set())).toEqual([]);
  });

  it("looks only through what the server offers", () => {
    const offered = offerOf(["dumbbell-bench-press", "incline-dumbbell-press"]);
    expect(
      ids(searchChoices("bank", offered, new Set(["dumbbell-bench-press"]))),
    ).toEqual(["incline-dumbbell-press"]);
  });

  it("finds the user's own exercise by its name", () => {
    const offered = candidatesOf([
      { exercise_id: "own-1", name_de: "Demo Zugschlitten" },
      { exercise_id: "unknown-to-this-card" },
    ]);
    expect(ids(searchChoices("schlitten", offered, new Set()))).toEqual([
      "own-1",
    ]);
  });

  it("suggests exercises for the session's muscle groups", () => {
    const present = new Set(["bench-press", "barbell-row"]);
    const list = suggestedChoices(EVERYTHING, present);
    expect(list.length).toBeGreaterThan(0);
    expect(ids(list).some((id) => present.has(id))).toBe(false);
    expect(new Set(list.map((c) => c.muscle_group)).size).toBe(2);
  });
});

describe("the targets of a new exercise", () => {
  const row = (
    exerciseId: string,
    sets: number,
    repMin: number,
    repMax: number,
    main = false,
  ) => ({ exerciseId, sets, repMin, repMax, hold: false, main });
  const main = row("bench-press", 5, 3, 5, true);
  const isolation = { mechanic: "isolation" as const };
  const compound = { mechanic: "compound" as const };

  it("never copies the main lift", () => {
    expect(newExerciseTargets(isolation, [main])).toEqual({
      target_sets: 3,
      rep_min: 10,
      rep_max: 15,
    });
    expect(newExerciseTargets(compound, [main])).toEqual({
      target_sets: 3,
      rep_min: 8,
      rep_max: 12,
    });
  });

  it("follows the last accessory of the same kind, three sets at most", () => {
    const rows = [
      main,
      row("incline-dumbbell-press", 4, 6, 10),
      row("pec-deck", 2, 12, 20),
    ];
    expect(newExerciseTargets(compound, rows)).toEqual({
      target_sets: 3,
      rep_min: 6,
      rep_max: 10,
    });
    expect(newExerciseTargets(isolation, rows)).toEqual({
      target_sets: 2,
      rep_min: 12,
      rep_max: 20,
    });
  });

  it("gives a hold its seconds", () => {
    expect(newExerciseTargets({ hold_s: 30 }, [main])).toEqual({
      target_sets: 3,
      target_seconds: 30,
    });
  });
});

async function firstSession() {
  const c = await proposedPlan(STRENGTH);
  const state = await c.state();
  const session = proposalSessionsOf(state).get(
    state.plan!.sessions[0]!.session_id,
  )!;
  return { c, state, session };
}

const rows = (
  session: Awaited<ReturnType<typeof firstSession>>["session"],
  panel: OpenPanel,
) =>
  renderToStaticMarkup(
    <ProposalExercises
      session={session}
      editor={editor}
      panel={panel}
      setPanel={noop}
    />,
  );

describe("add, remove and the weight pill (G1, G6)", () => {
  it("offers to add an exercise to the session", async () => {
    const { session } = await firstSession();
    expect(rows(session, null)).toContain("Übung hinzufügen");
    const open = rows(session, {
      id: `add:${session.sessionId}`,
      mode: "add",
    });
    expect(open).toContain('aria-label="Übung suchen"');
    expect(open).toContain("Abbrechen");
  });

  it("offers removal in the row menu and asks before it happens", async () => {
    const { session } = await firstSession();
    const row = session.rows[0]!;
    expect(rows(session, { id: row.id, mode: "menu" })).toContain(
      "Übung entfernen",
    );
    const confirm = rows(session, { id: row.id, mode: "remove" });
    expect(confirm).toContain("Wirklich entfernen");
    expect(confirm).toContain("Abbrechen");
  });

  it("makes the weight pill the button it looks like", async () => {
    const { session } = await firstSession();
    const weighted = session.rows.find((r) => r.load.kind !== "bodyweight")!;
    expect(rows(session, null)).toContain(
      `Gewicht ändern für ${weighted.name}`,
    );
  });

  it("has a way back out of the list", () => {
    const list = renderToStaticMarkup(
      <ExerciseChooser
        title="Ähnliche Übungen"
        suggestions={[]}
        offered={EVERYTHING}
        present={new Set()}
        onPick={noop}
        onCancel={noop}
      />,
    );
    expect(list).toContain("Abbrechen");
    expect(list).toContain("Übung suchen");
  });
});

describe("the day field (G3, G7)", () => {
  it("is a plain button in the card, no floating menu", async () => {
    const { state } = await firstSession();
    const html = renderToStaticMarkup(
      <DayPicker
        state={{ plan: state.plan, plan_validation: null }}
        sessionId={state.plan!.sessions[0]!.session_id}
        editor={{ ...editor, brought: ["Beine an zwei Tagen in Folge."] }}
      />,
    );
    expect(html).toContain('aria-haspopup="listbox"');
    expect(html).not.toContain("<select");
    // The server's hint is shown, nothing is locked.
    expect(html).toContain("Beine an zwei Tagen in Folge.");
    expect(html).not.toContain('disabled=""');
  });

  it("on a taken day offers to trade or to put both there", async () => {
    const { state } = await firstSession();
    const units = weekUnitsOf(state.plan!);
    const [a, b] = units;
    const choice = dayChoiceOf(units, a!.id, b!.day!);
    expect(choice.taken?.id).toBe(b!.id);
    expect(choice.move).toEqual([
      {
        type: "set_session_weekday",
        session_id: a!.id,
        preferred_weekday: b!.day,
      },
    ]);
    expect(choice.swap).toHaveLength(2);
    expect(dayChoiceOf(units, a!.id, 7).taken).toBeNull();
  });
});

describe("hints a change brings (G3)", () => {
  const check = (...codes: string[]) =>
    ({
      findings: codes.map((code) => ({
        code,
        class: "hint",
        scope: {},
        message_de: `${code}.`,
      })),
    }) as unknown as PlanValidationResult;

  it("are the new ones only", () => {
    expect(broughtHints(check("A"), check("A", "B"))).toEqual(["B."]);
    expect(broughtHints(null, check("B"))).toEqual([]);
  });
});

describe("texts of the plan (G8)", () => {
  const item = (id: string, muscle: string, sets: number, order: number) => ({
    plan_item_id: `i${order}`,
    exercise_id: id,
    exercise_name: id,
    exercise_primary_muscle: muscle,
    exercise_order: order,
    status: "active",
    target_sets: sets,
    rep_min: 8,
    rep_max: 10,
    target_load_kg: null,
    target_load_basis: "total",
  });
  const planOf = (exercises: unknown[]) =>
    ({
      name: "Demo",
      sessions: [
        {
          session_id: "s1",
          session_name: "Unterkörper",
          preferred_weekday: 1,
          exercises,
        },
      ],
      run_sessions: [],
    }) as unknown as Parameters<typeof cardPlanFrom>[0];

  it("names a session after what it mostly trains", () => {
    const plan = cardPlanFrom(
      planOf([
        item("squat", "Beine", 4, 1),
        item("barbell-row", "Rücken", 3, 2),
        item("leg-press", "Beine", 3, 3),
        item("barbell-curl", "Arme", 2, 4),
      ]),
      null,
      [],
    );
    expect(plan!.days[0]!.focus).toBe("Beine");
  });

  it("never calls a band exercise bodyweight", () => {
    const stored = planOf([
      {
        ...item("band-pallof-press", "Bauch", 3, 1),
        target_load_basis: "bodyweight_only",
      },
    ]);
    const row = proposalSessionsOf({
      plan: stored,
      load_estimates: [],
    }).get("s1")!.rows[0]!;
    expect(row.detail).toContain("Widerstandsband");
    expect(JSON.stringify(row)).not.toContain("Körpergewicht");
  });

  it("says which press is missing, by its full name", () => {
    const state = {
      session: {
        profile: {
          training: {
            primary_goal: "strength",
            experience: "intermediate",
            known_loads: { "overhead-press": { load_kg: 40, reps: 5 } },
          },
        },
      },
    } as unknown as OnboardingState;
    const plan = {
      days: [
        {
          kind: "strength",
          exercises: [{ exerciseId: "dumbbell-shoulder-press" }],
        },
      ],
    } as never;
    expect(goalsWithoutExerciseOf(state, plan, "2026-12-03")).toEqual([
      "Schulterdrücken mit Langhantel",
    ]);
  });
});
