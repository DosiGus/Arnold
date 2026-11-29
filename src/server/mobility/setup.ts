/**
 * The mobility answer of the setup, handed to the mobility service as an
 * ordinary `update_mobility_profile` write once the setup is finished.
 *
 * Nothing here touches a table: the mobility service checks the caller and
 * the request id like for any other profile write. The answer "no" is stored
 * as well, so the question is never asked again.
 */
import { createHash } from "node:crypto";
import type { MobilityPreference } from "../../shared/mobility-contract.js";
import type { MobilityService } from "./service.js";

/**
 * Writes the setup's mobility answer, with the mat answer when one was given,
 * into the user's profile. The request id
 * comes from the onboarding session, so finishing the setup twice (a retry
 * after an interrupted finish) replays the same write instead of writing
 * again, and an answer changed in the chat afterwards is never overwritten by
 * the replay. An answer equal to the stored one writes nothing.
 */
export async function recordSetupMobilityProfile(
  mobility: Pick<MobilityService, "updateProfile">,
  preference: MobilityPreference,
  onboardingSessionId: string,
  context: unknown,
  /** The setup's mat answer (D-07); absent when the user was not asked. */
  hasMat?: boolean,
): Promise<void> {
  const response = await mobility.updateProfile(
    {
      // The answer is part of the id: finishing again with the same answer
      // repeats the same write, and a setup the user went back into and
      // finished with another answer writes that answer (a fixed id per
      // setup made the second finish fail for good).
      request_id: `setup-mobility-${onboardingSessionId}-${createHash("sha256")
        .update(JSON.stringify([preference, hasMat ?? null]))
        .digest("hex")
        .slice(0, 12)}`,
      preference,
      ...(hasMat === undefined ? {} : { has_mat: hasMat }),
    },
    context,
  );
  if (!response.ok)
    throw new Error(
      response.error?.message ?? "Mobility-Angaben nicht gespeichert.",
    );
}
