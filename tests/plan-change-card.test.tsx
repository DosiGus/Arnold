/**
 * The cards "Planänderung" and "Anpassung auf Zeit" (Befunde C1–C4, C6):
 * moved days are named, nothing stored shows raw, changes are grouped per
 * unit, a draft that cannot be taken over says why, and the chat is told what
 * the user tapped. All data is synthetic.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { harness } from "./fixtures/arnold-plan";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { diffOverrides } from "../src/server/plan/comparison";
import { diffRunSessions } from "../src/server/plan/run-sessions";
import {
  isRebuild,
  planChangeGroups,
  planWeekRows,
} from "../src/shared/plan-change-rows";
import type {
  PlanAdjustmentEffect,
  PlanChange,
  PlanRunSession,
  PlanValidationResult,
  PlanVersionComparison,
} from "../src/shared/plan-contract";
import {
  adjustmentNote,
  planChangeModel,
  planChangeNote,
  planDecisionNote,
  type AdjustmentModel,
} from "../src/views/model/plan-change";
import {
  ChangeGroups,
  DraftNotices,
  DraftOutcome,
  PlanChangeCard,
} from "../src/views/live/card-plan-change";

/** The card's three reads, answered by the test. */
const host = vi.hoisted(() => ({
  answers: {} as Record<string, () => unknown>,
  load: null as null | (() => Promise<unknown>),
  state: { data: null as unknown, failed: false },
}));
vi.mock("../src/views/arnold-client", async (original) => ({
  ...(await original<object>()),
  useArnoldTool: (name: string) => ({
    call: async () => host.answers[name]!(),
    pending: false,
  }),
}));
// Static rendering runs no effects: the test runs the card's load itself.
vi.mock("../src/views/live/card-kit", async (original) => ({
  ...(await original<object>()),
  useLoad: (load: () => Promise<unknown>) => {
    host.load = load;
    return { ...host.state, reload: async () => {} };
  },
}));

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
}));

const change = (
  kind: PlanChange["kind"],
  parts: Partial<PlanChange> = {},
): PlanChange => ({
  kind,
  session_id: null,
  session_name: null,
  plan_item_id: null,
  exercise_id: null,
  exercise_name: null,
  field: null,
  before: null,
  after: null,
  label: "technisch",
  ...parts,
});

const card = (changes: PlanChange[]) =>
  renderToStaticMarkup(<ChangeGroups groups={planChangeGroups(changes)} />)
    .replace(/<[^>]+>/g, "|")
    .replace(/\|+/g, "|");

/** The fixture plan with usual weekdays: Push Mo, Pull Do, Legs Sa. */
function weekdayPlan() {
  const data = planFixtureDataset("active_ppl");
  const day: Record<string, number> = {
    "pfx-s-push": 1,
    "pfx-s-pull": 4,
    "pfx-s-legs": 6,
  };
  return {
    ...data,
    planItems: data.planItems.map((i) =>
      i.plan_version_id === "pfx-v2"
        ? { ...i, preferred_weekday: day[i.session_id] }
        : i,
    ),
  };
}

async function compared(...edits: unknown[]) {
  const h = harness("active_ppl", { dataset: weekdayPlan() });
  const draft = (
    await h.ok("create_plan_version", {
      request_id: "c-v",
      source_plan_version_id: "pfx-v2",
    })
  ).plan!.version;
  await h.ok("update_plan_draft", {
    request_id: "c-e",
    plan_version_id: draft.plan_version_id,
    expected_row_revision: draft.row_revision,
    edits,
  });
  return h.plans.compare({
    from_plan_version_id: "pfx-v2",
    to_plan_version_id: draft.plan_version_id,
  });
}

describe("C1: a moved training day is named", () => {
  it("says the day of a strength session old → new", async () => {
    const comparison = await compared({
      type: "set_session_weekday",
      session_id: "pfx-s-pull",
      preferred_weekday: 5,
    });
    expect(comparison.changes.map((c) => c.label)).toContain(
      "Pull: Donnerstag → Freitag",
    );
    expect(comparison.headline).toContain("1 Tag gewechselt");
    expect(comparison.summary.targets_changed).toBe(0);
    const [group] = planChangeGroups(comparison.changes);
    expect(group).toMatchObject({
      title: "Pull",
      status: "changed",
      rows: [{ label: "Tag", before: "Donnerstag", after: "Freitag" }],
    });
  });

  it("names the day of runs, cardio and mobility in full", () => {
    const rows = planChangeGroups(
      ["Fahrtspiel", "Rad", "Beweglichkeit"].map((name, i) =>
        change("targets_changed", {
          session_id: name,
          session_name: name,
          field: i === 2 ? "placement" : "preferred_weekday",
          before: i === 0 ? "Donnerstag" : "Do",
          after: i === 0 ? "kein Wunschtag" : "Fr",
        }),
      ),
    ).map((g) => [g.title, g.rows[0]!.before, g.rows[0]!.after]);
    expect(rows).toEqual([
      ["Fahrtspiel", "Donnerstag", "kein fester Tag"],
      ["Rad", "Donnerstag", "Freitag"],
      ["Beweglichkeit", "Donnerstag", "Freitag"],
    ]);
  });

  it("does not list a mobility name that only follows the moved day", () => {
    const moved = change("targets_changed", {
      session_id: "legs",
      session_name: "Unterkörper",
      field: "preferred_weekday",
      before: "Donnerstag",
      after: "Freitag",
    });
    const renamed = change("session_renamed", {
      session_id: "mob",
      session_name: "Mobility nach dem Krafttraining (Freitag)",
      label: "Mobility-Einheit umbenannt",
      field: "session_name",
      before: "Mobility nach dem Krafttraining (Donnerstag)",
      after: "Mobility nach dem Krafttraining (Freitag)",
    });
    expect(planChangeGroups([moved, renamed]).map((g) => g.title)).toEqual([
      "Unterkörper",
    ]);
    // Without a moved day, or with another name, the rename stays.
    expect(planChangeGroups([renamed])).toHaveLength(1);
    expect(
      planChangeGroups([moved, { ...renamed, after: "Dehnen (Freitag)" }]),
    ).toHaveLength(2);
  });
});

describe("C2: nothing stored is shown raw", () => {
  const run = (over: Partial<PlanRunSession>): PlanRunSession => ({
    plan_run_session_id: "pr1",
    session_id: "r1",
    session_name: "Fahrtspiel",
    session_order: 1,
    run_type: "fartlek",
    template: { level: 0, minutes: [47, 47] },
    preferred_weekday: 4,
    status: "active",
    row_revision: 1,
    ...over,
  });

  it("says the duration and kind of a run in words", () => {
    const changes = diffRunSessions(
      [run({})],
      [run({ run_type: "base", template: { level: 1, minutes: [30, 30] } })],
    );
    for (const c of changes) expect(c.label).not.toMatch(/[{}[\]]|fartlek/);
    expect(planChangeGroups(changes)[0]!.rows).toMatchObject([
      { label: "Art", before: "Fahrtspiel", after: "Grundlage" },
      { label: "Dauer", before: "47 Minuten", after: "30 Minuten" },
    ]);
  });

  it("words the other fields of a run, cardio and the plan", () => {
    const rows = planChangeGroups([
      change("targets_changed", { field: "meters", after: "3000–5000" }),
      change("targets_changed", {
        field: "environment",
        before: "outdoor",
        after: "treadmill",
      }),
      change("targets_changed", {
        field: "intensity",
        before: "easy",
        after: "hard",
      }),
      change("targets_changed", {
        field: "modality",
        before: "bike",
        after: "cross_trainer",
      }),
      change("plan_metadata_changed", {
        field: "goal_key",
        before: "muscle_gain",
        after: "strength",
      }),
      change("plan_metadata_changed", {
        field: "split_key",
        before: "upper_lower",
        after: "push_pull_legs",
      }),
    ])[0]!.rows.map((r) => `${r.label}: ${r.before} → ${r.after}`);
    expect(rows).toEqual([
      "Strecke: nicht gesetzt → 3–5 km",
      "Ort: draußen → Laufband",
      "Intensität: locker → hart",
      "Art: Rad → Crosstrainer",
      "Trainingsziel: Muskeln aufbauen → Stärker werden",
      "Aufteilung: Oberkörper / Unterkörper → Push / Pull / Beine",
    ]);
  });

  it("only names a field it cannot put in words", () => {
    const page = card([
      change("targets_changed", {
        session_id: "r1",
        session_name: "Fahrtspiel",
        field: "template",
        before: '{"level":0,"minutes":[47,47]}',
        after: '{"level":1,"minutes":[30,30]}',
      }),
    ]);
    expect(page).toContain("Einstellung geändert");
    expect(page).not.toMatch(/level|minutes|template|\{/);
  });
});

describe("C3: changes are grouped per unit", () => {
  it("says what is new and what goes, with the targets", async () => {
    const comparison = await compared(
      {
        type: "add_plan_exercise",
        session_id: "pfx-s-legs",
        exercise_id: "plan-fx-split-squat",
        target_sets: 3,
        target_seconds: 40,
      },
      { type: "remove_session", session_id: "pfx-s-pull" },
      {
        type: "add_session",
        session_name: "Arme",
        preferred_weekday: 2,
        exercises: [
          {
            exercise_id: "plan-fx-curl",
            target_sets: 3,
            rep_min: 10,
            rep_max: 12,
          },
        ],
      },
    );
    const groups = planChangeGroups(comparison.changes);
    expect(groups.map((g) => [g.title, g.status])).toEqual([
      ["Legs", "changed"],
      ["Arme", "new"],
      ["Pull", "gone"],
    ]);
    expect(groups[0]!.added[0]).toMatch(/\(3 × 40 s\)$/);
    expect(groups[1]!.added[0]).toMatch(/\(3 × 10–12\)$/);
    const page = card(comparison.changes);
    expect(page).toContain("|Neu: ");
    expect(page).not.toContain("nicht dabei");
    // A rebuild starts with the new week in short.
    expect(isRebuild(comparison.changes)).toBe(true);
    expect(planWeekRows(comparison.week!)).toEqual([
      { key: "1", label: "Montag", value: "Push" },
      { key: "2", label: "Dienstag", value: "Arme" },
      { key: "6", label: "Samstag", value: "Legs" },
    ]);
  });

  it("drops positions that only moved because exercises did", () => {
    const [group] = planChangeGroups([
      change("exercise_removed", { session_name: "Push", before: "Flys" }),
      change("exercise_reordered", {
        session_name: "Push",
        exercise_name: "Dips",
        before: "3",
        after: "2",
      }),
    ]);
    expect(group).toMatchObject({ removed: ["Flys"], rows: [] });
  });

  it("names an exception by its rule, not by code or id", () => {
    const changes = diffOverrides(
      [],
      [
        {
          code: "no_rest_day",
          scope: {},
          user_wording: "egal",
          drawback_de: "x",
          created_at: "2026-11-17T09:00:00Z",
        },
      ],
    );
    expect(planChangeGroups(changes)[0]!.notes).toEqual([
      "Ausnahme gespeichert: Jede Woche braucht mindestens einen Ruhetag.",
    ]);
  });
});

const version = (name: string) =>
  ({ name, plan_version_id: "d", version_no: 3, row_revision: 2 }) as never;

const comparison = (changes: PlanChange[]) =>
  ({ to: version("Neu"), changes }) as unknown as PlanVersionComparison;

const context = { drafts: [{}], can_write: true } as never;

const validation = (
  over: Partial<PlanValidationResult>,
): PlanValidationResult =>
  ({
    valid: true,
    activatable: true,
    errors: [],
    warnings: [],
    recommendations: [],
    findings: [],
    ...over,
  }) as PlanValidationResult;

const finding = (cls: "hard" | "hint", message: string, fix: string) =>
  ({
    code: "no_rest_day",
    class: cls,
    message_de: message,
    fix_hint_de: fix,
    scope: {},
    status: "open",
    data: {},
  }) as never;

describe("C4: a draft that cannot be taken over says why first", () => {
  const changes = [change("plan_renamed", { before: "A", after: "B" })];

  it("takes reason and way out from the check, hints do not block", () => {
    const blocked = planChangeModel(
      context,
      comparison(changes),
      validation({
        valid: false,
        activatable: false,
        findings: [
          finding("hard", "Grund aus der Prüfung.", "So geht es weiter."),
          finding("hint", "Nur ein Hinweis.", "egal"),
        ],
      }),
    )!;
    expect(blocked.blockers).toEqual([
      "Grund aus der Prüfung. So geht es weiter.",
    ]);
    expect(blocked.hints).toEqual(["Nur ein Hinweis."]);
    expect(planChangeNote(blocked)).toContain("Grund aus der Prüfung.");

    const open = planChangeModel(
      context,
      comparison(changes),
      validation({ findings: [finding("hint", "Nur ein Hinweis.", "egal")] }),
    )!;
    expect(open.blockers).toEqual([]);
    expect(open.hints).toEqual(["Nur ein Hinweis."]);
  });

  it("never offers a draft the server would refuse without a reason", () => {
    const model = planChangeModel(
      context,
      comparison(changes),
      validation({ activatable: false }),
    )!;
    expect(model.blockers).toHaveLength(1);
  });
});

describe("a plan change while an adjustment for a while runs", () => {
  const effect = (
    outcome: PlanAdjustmentEffect["outcome"],
    message: string,
  ): PlanAdjustmentEffect => ({
    outcome,
    running: true,
    start_date_local: "2026-11-17",
    end_date_local: "2026-12-07",
    message,
  });
  const kept = effect("unchanged", "Bis Mo. 07.12. gilt noch deine Anpassung.");
  const outcome = (adjustments: PlanAdjustmentEffect[]) =>
    renderToStaticMarkup(
      <DraftOutcome
        kind="applied"
        name="Zweier"
        watch={null}
        adjustments={adjustments}
        onAsk={() => {}}
        onChanged={() => {}}
      />,
    );

  it("says before the yes what becomes of it", () => {
    const model = planChangeModel(context, {
      ...comparison([change("plan_renamed", { before: "A", after: "B" })]),
      adjustments: [kept],
    })!;
    expect(renderToStaticMarkup(<DraftNotices {...model} />)).toContain(
      kept.message,
    );
    expect(planChangeNote(model)).toContain(kept.message);
  });

  it("never claims that a plan counts now while the adjustment goes on", () => {
    const html = outcome([kept]);
    expect(html).not.toContain("gilt ab jetzt");
    expect(html).toContain(kept.message);
    expect(html).toContain("Anpassung absagen");
    const note = planDecisionNote("applied", {
      name: "Zweier",
      adjustments: [kept],
    });
    expect(note).not.toContain("gilt jetzt");
    expect(note).toContain(kept.message);
  });

  it("says that the plan counts when the adjustment follows", () => {
    const html = outcome([effect("carried", "Die Änderung gilt auch dort.")]);
    expect(html).toContain("gilt ab jetzt");
    expect(html).toContain("Die Änderung gilt auch dort.");
    expect(html).not.toContain("Anpassung absagen");
    expect(outcome([])).not.toContain("Anpassung");
  });
});

describe("C6: the chat learns what was tapped", () => {
  const plan = planChangeModel(
    context,
    comparison([change("plan_renamed", { before: "A", after: "B" })]),
  )!;

  it("says that the plan is taken over or thrown away", () => {
    expect(planDecisionNote("applied", plan)).toMatch(
      /„Übernehmen“ getippt.*gilt jetzt.*Nicht noch einmal/,
    );
    expect(planDecisionNote("declined", plan)).toContain("verworfen");
  });

  it("says that the adjustment already applies", () => {
    const model: AdjustmentModel = {
      id: "a",
      rowRevision: 2,
      status: "confirmed",
      title: "Heute kürzer",
      period: "Nur Do. 24.12.",
      sessions: [],
      groups: [],
      tooLong: [],
      hints: [],
      back: "Ab Fr. 25.12. gilt wieder dein normaler Plan.",
      confirmedText: "Gilt ab Do. 24.12.",
    };
    const note = adjustmentNote(model);
    expect(note).toContain("bestätigt und gespeichert. Gilt ab Do. 24.12.");
    expect(note).not.toContain("Nur der Klick");
    expect(adjustmentNote({ ...model, status: "cancelled" })).toContain(
      "abgesagt",
    );
    expect(adjustmentNote({ ...model, status: "draft" })).toContain(
      "noch nicht wirksam",
    );
  });
});

describe("C4: the rendered card offers only what will work", () => {
  /** Renders, loads as `useLoad` does, and renders what came of it. */
  async function opened(check: () => unknown) {
    host.answers = {
      get_plan_editor_context: () => ({
        active_plan_version_id: "a",
        drafts: [{ plan_version_id: "d" }],
        can_write: true,
      }),
      compare_plan_versions: () =>
        comparison([change("plan_renamed", { before: "A", after: "B" })]),
      validate_training_plan: check,
    };
    host.state = { data: null, failed: false };
    const render = () =>
      renderToStaticMarkup(
        <PlanChangeCard onBack={noop} onAsk={noop} onChanged={noop} />,
      );
    render();
    try {
      host.state = { data: await host.load!(), failed: false };
    } catch {
      host.state = { data: null, failed: true };
    }
    return render();
  }
  const buttons = (page: string) =>
    [...page.matchAll(/<button[^>]*>(.*?)<\/button>/gs)].map((m) =>
      m[1]!.replace(/<[^>]+>/g, ""),
    );

  it("offers to take over a draft the check lets through", async () => {
    const page = await opened(() => validation({}));
    expect(buttons(page)).toContain("Übernehmen");
  });

  it("says above the changes which training days a rebuild kept", async () => {
    const line = "Wie in deinem bisherigen Plan gelegt: Oberkörper am Freitag.";
    const load = opened(() => validation({}));
    const compare = host.answers.compare_plan_versions!;
    host.answers.compare_plan_versions = () => ({
      ...(compare() as object),
      kept_days: [line],
    });
    const page = await load;
    expect(page).toContain("Deine Trainingstage");
    expect(page).toContain(line);
    expect(await opened(() => validation({}))).not.toContain(
      "Deine Trainingstage",
    );
  });

  it("offers „Mit Arnold anpassen“ and the reason for a blocked one", async () => {
    const page = await opened(() =>
      validation({
        valid: false,
        activatable: false,
        findings: [finding("hard", "Grund aus der Prüfung.", "So geht es.")],
      }),
    );
    expect(page).toContain("Grund aus der Prüfung. So geht es.");
    expect(buttons(page)).toContain("Mit Arnold anpassen");
    expect(buttons(page)).toContain("Nicht übernehmen");
    expect(buttons(page)).not.toContain("Übernehmen");
  });

  it("shows the load error, not the button, when the check fails", async () => {
    const page = await opened(() => {
      throw new Error("offline");
    });
    expect(page).toContain("Das lässt sich gerade nicht laden.");
    expect(buttons(page)).toContain("Erneut versuchen");
    expect(buttons(page)).not.toContain("Übernehmen");
  });
});

const noop = () => {};
