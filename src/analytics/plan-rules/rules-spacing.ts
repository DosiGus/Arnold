/**
 * Check rules: Abstände Lauf und Beine, harte Einheiten (W3-02). The register
 * (`codes.ts`) owns class, rule id, texts and status; a rule only returns
 * its raw findings. Derived values come from `RuleInput` (evaluate.ts),
 * never computed here. Empty frame of ARN-WP W3-01; the rule package fills it.
 */
import type { PlanRule } from "../planner/types.js";

export const SPACING_RULES: readonly PlanRule[] = [];
