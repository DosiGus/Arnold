/** The confirmed health notice, as the setup card sends it. */
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";

export const NOTICE = {
  acknowledge: true,
  text_version: HEALTH_NOTICE_TEXT_VERSION,
  adult_confirmed: true,
} as const;

/** The same as the profile stores it. */
export const STORED_NOTICE = {
  text_version: HEALTH_NOTICE_TEXT_VERSION,
  acknowledged_at_utc: "2026-12-01T08:00:00Z",
  adult_confirmed: true,
} as const;
