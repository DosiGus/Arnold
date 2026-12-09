/**
 * The proposal card's edit queue (OBP-006): calls run one after another,
 * a success reloads, failures become a German sentence, and a revision
 * conflict reads the draft again and retries once.
 */
import { describe, expect, it } from "vitest";
import type { PlanWriteResponse } from "../src/shared/plan-contract";
import { ArnoldCallError } from "../src/views/arnold-client";
import {
  createPlanEditor,
  editErrorText,
  type DraftRef,
  type PlanEdit,
} from "../src/views/onboarding/use-plan-edit";

type Args = {
  request_id: string;
  plan_version_id: string;
  expected_row_revision: number;
  edits: PlanEdit[];
};

const ok = (revision: number) =>
  ({
    ok: true,
    result: {
      plan: { version: { plan_version_id: "v1", row_revision: revision } },
    },
  }) as unknown as PlanWriteResponse;

function setup(
  write: (a: Args) => Promise<PlanWriteResponse>,
  server: { draft: DraftRef } = {
    draft: { plan_version_id: "v1", row_revision: 1 },
  },
) {
  const card = { draft: { ...server.draft } as DraftRef | null };
  const log = {
    reloads: 0,
    pending: [] as boolean[],
    errors: [] as (string | null)[],
  };
  let n = 0;
  const editor = createPlanEditor({
    draft: () => card.draft,
    readDraft: async () => server.draft,
    write,
    reload: async () => {
      log.reloads += 1;
      card.draft = { ...server.draft };
    },
    requestId: () => `r${++n}`,
    onPending: (p) => log.pending.push(p),
    onError: (e) => log.errors.push(e),
  });
  return { editor, log, card };
}

const estimate: PlanEdit[] = [{ type: "estimate_plan_loads" }];

describe("the plan edit queue", () => {
  it("runs calls one after another, each with its own request and the newest revision", async () => {
    const server = { draft: { plan_version_id: "v1", row_revision: 1 } };
    const calls: Args[] = [];
    let active = 0;
    let overlap = false;
    const { editor, log } = setup(async (a) => {
      calls.push(a);
      active += 1;
      if (active > 1) overlap = true;
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      server.draft = {
        plan_version_id: "v1",
        row_revision: a.expected_row_revision + 1,
      };
      return ok(a.expected_row_revision + 1);
    }, server);
    const results = await Promise.all([
      editor.edit(estimate),
      editor.edit(estimate),
    ]);
    expect(results).toEqual([true, true]);
    expect(overlap).toBe(false);
    expect(calls.map((c) => c.expected_row_revision)).toEqual([1, 2]);
    expect(calls.map((c) => c.request_id)).toEqual(["r1", "r2"]);
    expect(log.reloads).toBe(2);
    expect(log.pending[0]).toBe(true);
    expect(log.pending.at(-1)).toBe(false);
  });

  it("reports a failure as a sentence and still reloads the server state", async () => {
    const { editor, log } = setup(async () => {
      throw new ArnoldCallError(
        "update_plan_draft",
        "VALIDATION_ERROR",
        "target_load_kg: raw",
      );
    });
    expect(await editor.edit(estimate)).toBe(false);
    expect(log.errors.at(-1)).toBe(
      "Diese Änderung passt so nicht in den Plan.",
    );
    expect(log.errors.at(-1)).not.toContain("target_load_kg");
    expect(log.reloads).toBe(1);
  });

  it("treats ok: false like a failure", async () => {
    const { editor, log } = setup(
      async () =>
        ({
          ok: false,
          result: null,
          error: { code: "PLAN_NOT_EDITABLE", message: "x" },
        }) as unknown as PlanWriteResponse,
    );
    expect(await editor.edit(estimate)).toBe(false);
    expect(log.errors.at(-1)).toBe(
      "Dieser Plan lässt sich hier nicht mehr ändern.",
    );
  });

  it("retries a revision conflict once with the server's revision", async () => {
    const server = { draft: { plan_version_id: "v1", row_revision: 1 } };
    const seen: number[] = [];
    const { editor, log } = setup(async (a) => {
      seen.push(a.expected_row_revision);
      if (a.expected_row_revision !== 4)
        throw new ArnoldCallError(
          "update_plan_draft",
          "REVISION_CONFLICT",
          "stale",
        );
      return ok(5);
    }, server);
    server.draft = { plan_version_id: "v1", row_revision: 4 };
    expect(await editor.edit(estimate)).toBe(true);
    expect(seen).toEqual([1, 4]);
    expect(log.errors.at(-1)).toBeNull();
  });

  it("gives up after the one retry", async () => {
    let calls = 0;
    const { editor, log } = setup(async () => {
      calls += 1;
      throw new ArnoldCallError(
        "update_plan_draft",
        "REVISION_CONFLICT",
        "stale",
      );
    });
    expect(await editor.edit(estimate)).toBe(false);
    expect(calls).toBe(2);
    expect(log.errors.at(-1)).toContain("aktuellen Stand");
  });

  // U4: a stale card must not write its old values over newer ones.
  const plan = (sets: number, otherSets = 3) =>
    ({
      sessions: [
        {
          session_id: "s1",
          exercises: [
            { plan_item_id: "i1", target_sets: sets },
            { plan_item_id: "i2", target_sets: otherSets },
          ],
        },
      ],
    }) as unknown as DraftRef["plan"];
  const reps: PlanEdit[] = [
    {
      type: "update_plan_exercise_targets",
      plan_item_id: "i1",
      targets: { target_sets: 2, rep_min: 8, rep_max: 10 },
    },
  ];
  const stale = async (fresh: DraftRef["plan"]) => {
    const server: { draft: DraftRef } = {
      draft: { plan_version_id: "v1", row_revision: 1, plan: plan(2) },
    };
    const seen: number[] = [];
    const run = setup(async (a) => {
      seen.push(a.expected_row_revision);
      if (a.expected_row_revision !== 4)
        throw new ArnoldCallError("t", "REVISION_CONFLICT", "stale");
      return ok(5);
    }, server);
    server.draft = { plan_version_id: "v1", row_revision: 4, plan: fresh };
    return { done: await run.editor.edit(reps), seen, log: run.log };
  };

  it("does not repeat an edit whose position changed elsewhere", async () => {
    const { done, seen, log } = await stale(plan(4));
    expect(done).toBe(false);
    expect(seen).toEqual([1]);
    expect(log.errors.at(-1)).toContain("aktuellen Stand");
    expect(log.reloads).toBe(1);
  });

  it("repeats it when only another position changed", async () => {
    const { done, seen } = await stale(plan(2, 5));
    expect(done).toBe(true);
    expect(seen).toEqual([1, 4]);
  });

  it("names the rule of a refused activation and says if an exception goes (W7-02)", () => {
    const refused = (code: string) =>
      new ArnoldCallError("activate_plan", "PLAN_INVALID", "", false, [
        `PLAN_RULE_VIOLATION: ${code}: Der Lauf liegt am Beintag.`,
      ]);
    expect(editErrorText(refused("run_inside_heavy_leg_session"))).toMatch(
      /^Das geht so nicht: Der Lauf liegt am Beintag\. .*Ausnahme/,
    );
    expect(editErrorText(refused("no_rest_day"))).toBe(
      "Das geht so nicht: Der Lauf liegt am Beintag. Dafür gibt es keine Ausnahme.",
    );
    expect(
      editErrorText(new ArnoldCallError("t", "OVERRIDE_NOT_ALLOWED", "")),
    ).toBe("Für diese Regel gibt es keine Ausnahme.");
    expect(editErrorText(new ArnoldCallError("t", "INVALID_HOLD", ""))).toMatch(
      /Sekunden/,
    );
  });

  it("knows a German sentence for an unknown failure", () => {
    expect(editErrorText(new ArnoldCallError("t", "SOMETHING_NEW", ""))).toBe(
      "Das hat nicht geklappt. Bitte versuch es noch einmal.",
    );
    // A fault in the card itself is told apart from a refusal.
    expect(editErrorText(new Error("boom"))).toMatch(
      /In der Karte ist etwas schiefgegangen/,
    );
  });
});
