/**
 * The voluntary consent to body data: nothing of it is stored without the
 * user's click under the current text, and revoking deletes it everywhere in
 * the setup while the plan stays. The person is invented.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { withArnoldContext } from "../src/server/auth/guarded-server";
import type { AuthenticatedArnoldContext } from "../src/server/auth/identity";
import { AuthenticatedOnboardingAccessControl } from "../src/server/onboarding/access";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { catalogRow } from "../src/server/account/catalog";
import { BODY_DATA_FIELDS } from "../src/shared/body-consent";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import type { OnboardingProfilePatch } from "../src/shared/onboarding-contract";
import { BODY_CONSENT, NOTICE } from "./helpers/health-notice";
import { STRENGTH } from "./helpers/v2-proposal";

const id = () => ({ request_id: randomUUID() });
const ME = {
  userId: "user-1",
  scopes: ["arnold.read", "arnold.write", "arnold.plan"],
} as unknown as AuthenticatedArnoldContext;
const as = (name: string, run: () => Promise<void>) =>
  it(name, () => withArnoldContext(ME, run));

const BODY = {
  sex: "male",
  age_years: 30,
  height_cm: 180,
  body_weight_kg: 80,
  protect_areas: ["knee"],
} as const;

async function setup() {
  let now = Date.parse("2026-12-22T10:00:00Z");
  const { onboarding: service, onboardingRepository: repository } =
    createFixtureOnboarding({
      dataset: {
        ...planFixtureDataset("empty"),
        exercises: STARTER_EXERCISES.map((e) =>
          catalogRow(e, "2026-01-01T00:00:00Z"),
        ),
      },
      access: new AuthenticatedOnboardingAccessControl("user-1"),
      clock: () => new Date((now += 1000)),
    });
  await service.startOnboarding(id(), ME);
  const save = (profile: OnboardingProfilePatch) =>
    service.updateProfile({ ...id(), profile }, ME);
  const profile = async () =>
    (await service.getOnboardingState({}, ME)).session.profile;
  const grant = () =>
    service.setBodyDataConsent({ ...id(), ...BODY_CONSENT }, ME);
  /** Through the whole setup, with body data. */
  const finish = async () => {
    expect((await grant()).ok).toBe(true);
    const saved = await save({
      path: "arnold_plan",
      person: { health_notice: NOTICE, ...BODY, protect_areas: ["knee"] },
      training: STRENGTH,
    });
    expect(saved.ok, saved.error?.message).toBe(true);
    const plan = (await service.buildPlanProposal(id(), ME)).state!.plan!;
    const confirmed = await service.confirmPlan(
      {
        ...id(),
        finish_later: true,
        confirmation: {
          plan_version_id: plan.plan_version_id,
          row_revision: plan.row_revision,
          confirmed: true,
        },
      },
      ME,
    );
    expect(confirmed.ok, confirmed.error?.message).toBe(true);
    expect((await service.finishSetup(id(), ME)).ok).toBe(true);
    return plan.plan_version_id;
  };
  return { service, repository, save, profile, grant, finish };
}

describe("without the consent", () => {
  as(
    "every body answer is refused, and nothing of the call is stored",
    async () => {
      const s = await setup();
      for (const [field, value] of Object.entries(BODY)) {
        const refused = await s.save({
          path: "arnold_plan",
          person: { [field]: value },
        } as OnboardingProfilePatch);
        expect(refused.error?.code, field).toBe("BODY_CONSENT_REQUIRED");
      }
      const refused = await s.save({
        person: {
          protect_areas_temp: [{ area: "knee", set_local: "2026-12-22" }],
        },
      } as OnboardingProfilePatch);
      expect(refused.error?.code).toBe("BODY_CONSENT_REQUIRED");
      expect(await s.profile()).toMatchObject({ path: null, person: {} });
    },
  );

  as("the setup works to the plan", async () => {
    const s = await setup();
    const saved = await s.save({
      path: "arnold_plan",
      person: { health_notice: NOTICE },
      training: STRENGTH,
    });
    expect(saved.ok, saved.error?.message).toBe(true);
    const built = await s.service.buildPlanProposal(id(), ME);
    expect(built.ok, built.error?.message).toBe(true);
  });
});

describe("giving the consent", () => {
  as("needs the current text", async () => {
    const s = await setup();
    const refused = await s.service.setBodyDataConsent(
      { ...id(), ...BODY_CONSENT, text_version: "bd-0" },
      ME,
    );
    expect(refused.ok).toBe(false);
    expect((await s.profile()).person.body_consent).toBeUndefined();
  });

  as("stores version and server time, never a time from outside", async () => {
    const s = await setup();
    expect((await s.grant()).ok).toBe(true);
    expect((await s.profile()).person.body_consent).toEqual({
      text_version: BODY_CONSENT.text_version,
      granted_at_utc: expect.stringMatching(/^2026-12-22T10:00:/),
    });
    expect(
      (await s.save({ person: { ...BODY, protect_areas: ["knee"] } })).ok,
    ).toBe(true);
  });

  as("cannot be slipped in with the answers", async () => {
    const s = await setup();
    const smuggled = await s.save({
      person: {
        body_consent: {
          text_version: BODY_CONSENT.text_version,
          granted_at_utc: "2026-12-22T10:00:00Z",
        },
        age_years: 30,
      },
    } as unknown as OnboardingProfilePatch);
    expect(smuggled.ok).toBe(false);
    expect((await s.profile()).person).toEqual({});
  });
});

describe("revoking the consent", () => {
  for (const via of ["card", "chat"] as const)
    as(`deletes the body data and keeps the plan (${via})`, async () => {
      const s = await setup();
      const planId = await s.finish();
      const request = id();
      const revoke = () =>
        via === "card"
          ? s.service.setBodyDataConsent(
              { ...request, ...BODY_CONSENT, granted: false },
              ME,
            )
          : s.service.revokeBodyDataConsent(request, ME);
      const revoked = await revoke();
      expect(revoked.ok, revoked.error?.message).toBe(true);
      const { person } = revoked.state!.session.profile;
      expect(person.health_notice).toBeDefined();
      for (const field of [...BODY_DATA_FIELDS, "body_consent"] as const)
        expect(person[field], field).toBeUndefined();
      expect(revoked.state!.session.status).toBe("COMPLETED");
      expect(revoked.state!.plan!.plan_version_id).toBe(planId);
      // The same request again changes nothing more.
      const again = await revoke();
      expect(again.ok).toBe(true);
      expect(again.state!.session.revision).toBe(
        revoked.state!.session.revision,
      );
      expect((await s.save({ person: { age_years: 30 } })).error?.code).toBe(
        "BODY_CONSENT_REQUIRED",
      );
    });

  as(
    "leaves no copy in the answers kept for taking a change back",
    async () => {
      const s = await setup();
      await s.finish();
      expect((await s.save({ training: { session_minutes: 45 } })).ok).toBe(
        true,
      );
      expect((await s.service.revokeBodyDataConsent(id(), ME)).ok).toBe(true);
      const record = await s.repository.findLatestByOwner("user-1");
      const text = JSON.stringify(record);
      for (const key of [...BODY_DATA_FIELDS, "body_consent"])
        expect(text, key).not.toContain(`"${key}"`);
    },
  );
});
