/**
 * Stress test finding 16: `npm run dev:preview` could not build a plan on the
 * new planning way, because its 13 demo exercises have no planner traits. The
 * preview's data now carries the whole starter catalog. Synthetic data only.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { demoPreviewDataset } from "../src/server/plan/demo-history";
import { ArnoldDatasetSchema } from "../src/shared/arnold-schema-v1";
import { HEALTH_NOTICE_TEXT_VERSION } from "../src/shared/health-notice";

const NOW = new Date("2026-12-04T09:00:00Z");
const rid = () => randomUUID();

describe("the preview's data on the new planning way", () => {
  it("is a valid dataset", () => {
    expect(
      ArnoldDatasetSchema.safeParse(demoPreviewDataset("2026-12-04", NOW))
        .success,
    ).toBe(true);
  });

  it("builds a plan proposal from a finished setup", async () => {
    const { onboarding } = createFixtureOnboarding({
      planner: "v2",
      dataset: demoPreviewDataset("2026-12-04", NOW),
      clock: () => NOW,
    });
    await onboarding.startOnboarding({ request_id: rid() });
    const saved = await onboarding.updateProfile({
      request_id: rid(),
      profile: {
        path: "arnold_plan",
        person: {
          health_notice: {
            acknowledge: true,
            text_version: HEALTH_NOTICE_TEXT_VERSION,
            adult_confirmed: true,
          },
        },
        training: {
          primary_goal: "muscle_gain",
          experience: "intermediate",
          days_per_week: 3,
          session_minutes: 60,
          environment: "gym",
        },
      },
    });
    expect(saved.ok, saved.error?.message).toBe(true);
    // The brief has to be read before a proposal.
    const brief = await onboarding.getBrief({});
    expect(brief.week_plan!.sessions.length).toBeGreaterThan(0);
    // Empty picks: Arnold fills every place with its own first candidate.
    const submitted = await onboarding.submitPlanProposal({
      request_id: rid(),
      name: "Vorschauplan",
      origin: "ai_proposal",
      sessions: [],
      picks: [],
    });
    expect(submitted.ok, JSON.stringify(submitted.error)).toBe(true);
    expect(submitted.state!.plan!.sessions.length).toBeGreaterThan(0);
  });
});
