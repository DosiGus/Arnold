/**
 * Overrides (ARN-WP W3-01, F76, D-006, Handbuch 4.4): checking a requested
 * override, the server's disadvantage sentence and the match of an override
 * with a finding. Pure, no I/O, no clock.
 *
 * - Only overridable codes, otherwise `OVERRIDE_NOT_ALLOWED` (R-F76-01).
 * - `path = own_plan` takes no override at all (R-F76-09, AB-38).
 * - The user's own words, `OVERRIDE_USER_WORDS_LEN` characters after
 *   trimming, otherwise `OVERRIDE_REASON_MISSING` (R-F76-02).
 * - At most `OVERRIDES_MAX_PER_VERSION` per plan version; the next one is
 *   `OVERRIDE_LIMIT_EXCEEDED` (R-F76-04, U-b-33).
 * - `drawback_de` comes from `drawbackOf`, never from the model (R-F76-05).
 */
import {
  OVERRIDES_MAX_PER_VERSION,
  OVERRIDE_USER_WORDS_LEN,
} from "../planner/constants.js";
import type {
  Finding,
  Override,
  OverrideErrorCode,
  OverrideScope,
  PlannerProfile,
  PlanRuleCode,
  VolumeGroup,
} from "../planner/types.js";
import {
  DRAWBACKS,
  OVERRIDE_ERRORS,
  SCOPE_FIELDS,
  isPlanRuleCode,
  specOf,
} from "./codes.js";

const VOLUME_GROUPS: readonly VolumeGroup[] = [
  "chest",
  "back",
  "shoulders",
  "legs",
  "legs_front",
  "legs_back",
  "arms",
  "core",
  "calves",
];

type OverrideCheck =
  { ok: true } | { ok: false; error: OverrideErrorCode; fix_hint_de: string };

const fail = (
  error: OverrideErrorCode,
  fix_hint_de?: string,
): OverrideCheck => ({
  ok: false,
  error,
  fix_hint_de: fix_hint_de ?? OVERRIDE_ERRORS[error].fix_hint_de,
});

const FIELD_LABELS_DE: Record<keyof OverrideScope, string> = {
  weekday: "den Wochentag",
  session_id: "die Einheit",
  run_session_id: "den Lauf",
  muscle_group: "die Muskelgruppe",
};

/** The scope fields of a code that an override must name (OR-58 Nr. 1). */
function missingFields(
  code: PlanRuleCode,
  scope: OverrideScope,
): Array<keyof OverrideScope> {
  return (specOf(code).overridable_scope ?? []).filter(
    (field) => scope[field] === undefined,
  );
}

/** Is every set scope field allowed for the code and well formed? */
function scopeIsValid(code: PlanRuleCode, scope: OverrideScope): boolean {
  const allowed = specOf(code).overridable_scope ?? [];
  for (const key of Object.keys(scope)) {
    const field = key as keyof OverrideScope;
    const value = scope[field];
    if (value === undefined) continue;
    if (!SCOPE_FIELDS.includes(field) || !allowed.includes(field)) return false;
    if (field === "weekday") {
      if (
        !Number.isInteger(value) ||
        (value as number) < 1 ||
        (value as number) > 7
      )
        return false;
    } else if (field === "muscle_group") {
      if (!VOLUME_GROUPS.includes(value as VolumeGroup)) return false;
    } else if (typeof value !== "string" || value.trim() === "") return false;
  }
  return true;
}

/**
 * Checks a requested override against the code register, the user's words,
 * the scope and the overrides already on the version. Order of the checks:
 * path and code, words, scope and value, count.
 */
export function validateOverride(
  input: {
    code: string;
    scope?: OverrideScope;
    user_wording: string;
    value?: number;
  },
  existing: readonly Override[],
  path: PlannerProfile["path"],
): OverrideCheck {
  if (path === "own_plan")
    return fail(
      "OVERRIDE_NOT_ALLOWED",
      "Beim eigenen Plan gibt es keine Ausnahmen; Arnold gibt dazu nur Hinweise.",
    );
  if (!isPlanRuleCode(input.code) || specOf(input.code).class !== "overridable")
    return fail("OVERRIDE_NOT_ALLOWED");
  const words = input.user_wording.trim().length;
  if (
    words < OVERRIDE_USER_WORDS_LEN.min ||
    words > OVERRIDE_USER_WORDS_LEN.max
  )
    return fail("OVERRIDE_REASON_MISSING");
  if (!scopeIsValid(input.code, input.scope ?? {}))
    return fail(
      "OVERRIDE_NOT_ALLOWED",
      "Diese Ausnahme gilt nur für die ganze Woche oder für die passende Einheit, den Tag oder die Muskelgruppe.",
    );
  // An override without its scope fields would lift every finding of the
  // code in the version (OR-58 Nr. 1); only codes without fields take `{}`.
  const missing = missingFields(input.code, input.scope ?? {});
  if (missing.length > 0)
    return fail(
      "OVERRIDE_NOT_ALLOWED",
      `Diese Ausnahme braucht eine genaue Stelle: bitte nenne ${missing
        .map((field) => FIELD_LABELS_DE[field])
        .join(" und ")}.`,
    );
  if (
    input.value !== undefined &&
    (!Number.isFinite(input.value) || input.value < 0)
  )
    return fail("OVERRIDE_NOT_ALLOWED");
  // Same code and same place twice would count twice (OR-58 Nr. 4).
  const key = scopeKey(input.scope ?? {});
  if (existing.some((o) => o.code === input.code && scopeKey(o.scope) === key))
    return fail(
      "OVERRIDE_NOT_ALLOWED",
      "Für diese Stelle gibt es schon eine Ausnahme; sie gilt weiter.",
    );
  if (existing.length >= OVERRIDES_MAX_PER_VERSION)
    return fail("OVERRIDE_LIMIT_EXCEEDED");
  return { ok: true };
}

/**
 * The disadvantage sentence of an override (R-F76-05). One sentence per
 * code; the scope does not change it today (the plan card names the place).
 * Throws for a code that is not overridable: such an override never exists.
 */
export function drawbackOf(code: PlanRuleCode, scope: OverrideScope): string {
  void scope;
  const text = DRAWBACKS[code];
  if (specOf(code).class !== "overridable" || text === undefined)
    throw new Error(`no drawback for a code that is not overridable: ${code}`);
  return text;
}

/** Canonical key of a scope: fixed field order, unset fields left out. */
export function scopeKey(scope: OverrideScope): string {
  return SCOPE_FIELDS.filter((field) => scope[field] !== undefined)
    .map((field) => `${field}=${String(scope[field])}`)
    .join(";");
}

/**
 * Does the override lift the finding? Same code; the override sets every
 * scope field of its code (`{}` only for codes without fields, OR-58 Nr. 1)
 * and each has the same value in the finding's scope;
 * with `value`, the finding's `data.value` must be a number not above it
 * (e.g. the allowed weekly sets, R-F80-04). Only overridable codes match.
 */
export function overrideCovers(
  override: Override,
  finding: Pick<Finding, "code" | "scope" | "data">,
): boolean {
  if (override.code !== finding.code) return false;
  if (!isPlanRuleCode(override.code)) return false;
  if (specOf(override.code).class !== "overridable") return false;
  if (missingFields(override.code, override.scope).length > 0) return false;
  for (const field of SCOPE_FIELDS) {
    const wanted = override.scope[field];
    if (wanted !== undefined && finding.scope[field] !== wanted) return false;
  }
  if (override.value !== undefined) {
    const actual = finding.data.value;
    // Unknown is not 0: without a number in the finding the value cannot hold.
    if (typeof actual !== "number" || actual > override.value) return false;
  }
  return true;
}
