/**
 * Editing and showing the plan proposal: what the stress test of December 2026
 * found. Synthetic profiles only.
 */
import { describe, expect, it } from "vitest";
import { ArnoldCallError } from "../src/views/arnold-client";
import { confirmBlockersOf } from "../src/views/model/plan-v2";
import { setupErrorText } from "../src/views/onboarding/use-setup";
import { MIXED, proposedPlan, rid } from "./helpers/v2-proposal";

describe("9: a move that makes the plan unconfirmable", () => {
  it("says why beside the button, without a tool name anywhere", async () => {
    const c = await proposedPlan(MIXED);
    const before = await c.state();
    expect(confirmBlockersOf(before.plan_validation)).toEqual([]);

    // Sunday is none of the chosen training days.
    const moved = await c.edit([
      {
        type: "set_session_weekday",
        session_id: before.plan!.sessions[0]!.session_id,
        preferred_weekday: 7,
      },
    ]);
    expect(moved.ok).toBe(true);

    const state = await c.state();
    const lines = confirmBlockersOf(state.plan_validation);
    expect(lines.join(" ")).toContain(
      "Eine Einheit liegt auf einem Tag, an dem du nicht trainieren willst. Lege die Einheit auf einen deiner Trainingstage",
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
    expect([shown, ...lines].join(" ")).not.toMatch(
      /[a-z]+_[a-z]+|PLAN_|overrides/,
    );
  });
});
