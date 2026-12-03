/**
 * Check rules: Wochensätze, Beinlast, Schwerpunkt (W3-04). The register
 * (`codes.ts`) owns class, rule id, texts and status; a rule only returns
 * its raw findings. Derived values come from `RuleInput` (evaluate.ts),
 * never computed here. Empty frame of ARN-WP W3-01; the rule package fills it.
 */
import type { PlanRule } from "../planner/types.js";

export const VOLUME_RULES: readonly PlanRule[] = [];
