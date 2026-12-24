/**
 * Supplier of the planner profile (ARN-WP W3-06, Handbuch 4.6 "Profil und
 * Gerüst", OR-55 F10).
 *
 * The plan service never reads the setup itself; the onboarding side hands
 * it the caller's answers through this supplier, the way it hands over the
 * start weights (`useDraftStartLoads`). While a setup is open the answers
 * come from that session (run and mobility profiles are only written when it
 * finishes); afterwards from the newest completed setup (A1 K3), with the
 * stored run and mobility profiles on top. The translation itself is
 * `plannerProfileFor` (src/server/plan/planner-profile.ts).
 *
 * The identity comes only from the verified context (I-12): there is no
 * owner, session or profile argument. Identity and storage failures throw
 * (fail closed); they never turn into "no profile".
 */
import { createHash } from "node:crypto";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../shared/health-notice.js";
import type { ArnoldDataset } from "../../shared/arnold-schema-v1.js";
import {
  plannerProfileFor,
  type PlannerProfileRaw,
  type PlannerProfileSource,
} from "../plan/planner-profile.js";
import { sparedAreasOn } from "../../analytics/planner/protect-temp.js";
import type { OnboardingAccessControl } from "./access.js";
import { PULL_UP_ID } from "../../analytics/goal-suggestions.js";
import { pullUpTooHard } from "../../analytics/start-load.js";
import { shownPullUps } from "../plan/shown-pull-ups.js";
import { checkTimezone } from "../plan/plan-under-check.js";
import { localDay } from "../run/views.js";
import {
  isExpired,
  type OnboardingRecord,
  type OnboardingStateRepository,
} from "./repository.js";

export interface PlannerSourceOptions {
  repository: OnboardingStateRepository;
  access: OnboardingAccessControl;
  /** The caller's dataset (run and mobility profiles, active plan). */
  read: () => Promise<ArnoldDataset>;
  clock?: () => Date;
}

const ENDED = new Set(["COMPLETED", "CANCELLED", "EXPIRED"]);

/** The newest row by `updated_at_utc`; null when there is none. */
function newest<T extends { updated_at_utc: string }>(
  rows: readonly T[] | undefined,
): T | null {
  return (
    [...(rows ?? [])].sort((a, b) =>
      b.updated_at_utc.localeCompare(a.updated_at_utc),
    )[0] ?? null
  );
}

export function createPlannerProfileSource(
  options: PlannerSourceOptions,
): PlannerProfileSource {
  const now = () => options.clock?.() ?? new Date();
  return {
    async profileFor(context, answers) {
      const principal = await options.access.establish(context);
      const latest = await options.repository.findLatestByOwner(
        principal.subject,
      );
      const open =
        latest !== undefined &&
        !ENDED.has(latest.session.status) &&
        !isExpired(latest.session, now());
      const record: OnboardingRecord | undefined = open
        ? latest
        : await options.repository.findLatestCompletedByOwner(
            principal.subject,
          );
      if (!record) return null;
      await options.access.authorize(record, context);
      const dataset = await options.read();
      const stored = record.session.profile;
      const setup =
        answers?.equipment === undefined
          ? stored
          : {
              ...stored,
              training: { ...stored.training, equipment: answers.equipment },
            };
      const notice =
        setup.person.health_notice ??
        (await options.repository.findHealthNotice(
          principal.subject,
          HEALTH_NOTICE_TEXT_VERSION,
        ));
      const active = dataset.plans.find((p) => p.status === "active");
      const raw: PlannerProfileRaw = {
        setup,
        // During the setup the session's own answers are the only source.
        run_profile: open ? null : newest(dataset.runProfiles),
        mobility_profile: open ? null : newest(dataset.mobilityProfiles),
        health_notice: notice
          ? { text_version: notice.text_version, adult_confirmed: true }
          : null,
        // A digest, never the identity: it only spreads equal candidates.
        variation_seed: createHash("sha256")
          .update(`arnold-variation|${principal.subject}`)
          .digest("hex")
          .slice(0, 16),
        active_plan: active
          ? {
              days_per_week: active.days_per_week ?? null,
              goal_key: active.goal_key ?? null,
            }
          : null,
      };
      // "Today" is a local day of the dataset's zone (W6-08), never UTC.
      const today = localDay(now().toISOString(), checkTimezone(dataset));
      raw.today_local = today;
      const result = plannerProfileFor(raw);
      const spared = sparedAreasOn(setup.person, today);
      if (!result.ok) return { ...result, spared };
      const known = setup.training.known_pull_up ?? null;
      // The same judgement as in the plan's own build (`easePullUps`).
      const canPullUp =
        result.profile.strength_level === "beginner" &&
        !pullUpTooHard(
          { exercise_id: PULL_UP_ID },
          known,
          true,
          shownPullUps(dataset),
        );
      return {
        ...result,
        spared,
        profile: canPullUp
          ? { ...result.profile, pull_ups_known: true }
          : result.profile,
        known_pull_up: known,
      };
    },
  };
}
