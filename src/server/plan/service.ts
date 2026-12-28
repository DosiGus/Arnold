/**
 * `TrainingPlanService` — the one place that changes a training plan.
 *
 * Every plan mutation in the product, whether it arrives from a ChatGPT turn or
 * from a click in the editor, goes through `execute`. The MCP tools are thin
 * wrappers and the React app has no plan logic of its own, so a rule written
 * here cannot be bypassed by a UI that forgot about it.
 *
 * The invariants this service is responsible for:
 *
 *   - a new plan is always a draft, and activation is always a separate step
 *     carrying an explicit confirmation of one version *and* one revision;
 *   - an activated or archived version is never edited; changing it means
 *     deriving a new draft;
 *   - at most one version is active, enforced by archiving the previous one in
 *     the same atomic batch as the activation;
 *   - completed and running workouts keep the plan version they were recorded
 *     against — this service never writes to WORKOUTS or SETS at all;
 *   - success is reported only after the data contract held and the change,
 *     its audit events and its receipt were stored in one transaction.
 *
 * Writes run in the fixture profile and against the database
 * (src/server/db).
 */
import { z } from "zod";
import {
  MUSCLE_GROUP_LABEL,
  MUSCLE_GROUP_OF,
} from "../../shared/exercise-starter-catalog.js";
import { recoveryFor } from "../../shared/write-recovery.js";
import {
  ARNOLD_SCHEMA_VERSION,
  ArnoldExerciseSchema,
  type ArnoldDataset,
  type ArnoldExercise,
  type ArnoldPlanAdjustment,
  type ArnoldPlanItem,
  type ArnoldPlanVersion,
} from "../../shared/arnold-schema-v1.js";
import {
  PLAN_CONTRACT,
  PLAN_SCHEMA_LIMITS,
  PlanWriteInputs,
  PlanWriteResponseSchema,
  type EditorSlot,
  type PlanChange,
  type PlanContext,
  type PlanSchemaLimit,
  type PlanValidationResult,
  type PlanVersionComparison,
  type PlanWriteOperation,
  type PlanWriteResponse,
  type PlanWriteResult,
  type TrainingPlanList,
  type TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import {
  fingerprint,
  type Actor,
  type ArnoldStore,
  type AuditEvent,
  type AuthorizationGuard,
  type EntityChange,
  type Permission,
  type WriteMode,
} from "../workout/infrastructure.js";
import { commitWrite, type CommitPlan } from "./commit.js";
import {
  comparePlanVersions,
  diffOverrides,
  diffVersions,
} from "./comparison.js";
import {
  activePlan,
  draftPlans,
  hideTemporary,
  exerciseOptions,
  findPlan,
  projectFamilies,
  projectVersion,
  summarizeVersion,
  canTransition,
  editorSlots,
} from "./domain.js";
import { PlanError, planError, plannerFailed, toPlanError } from "./errors.js";
import { PlanAdjustmentService } from "./adjustments.js";
import {
  catalogForPlanner,
  plannerStateFor,
  withProfilePatch,
  type PlannerProfileSource,
} from "./planner-profile.js";
import {
  evaluatePlanWith,
  findingKey,
  PLAN_RULE_SET,
} from "../../analytics/plan-rules/evaluate.js";
import {
  QUANTITY_CODES,
  drawbackOf,
  overrideValueOf,
  scopeKey,
  validateOverride,
} from "../../analytics/plan-rules/overrides.js";
import {
  SCOPE_FIELDS,
  isPlanRuleCode,
} from "../../analytics/plan-rules/codes.js";
import type {
  CheckContext,
  EvaluationResult,
  Finding,
  Override,
  PlannerProfile,
  PlanRule,
  StoredScaffold,
} from "../../analytics/planner/types.js";
import {
  ArnoldPlanCardioSessionSchema,
  ArnoldPlanRunSessionSchema,
  ArnoldPlanVersionSchema,
} from "../../shared/arnold-schema-v1.js";
import type {
  OverrideInput,
  PlanValidationIssue,
} from "../../shared/plan-contract.js";
import { shownPullUps } from "./shown-pull-ups.js";
import {
  buildPlanFromPicks,
  easePullUps,
  type BuiltPlan,
} from "./build-from-picks.js";
import { carryAdjustments } from "./adjustment-carry.js";
import { currentAdjustments } from "./adjustment-rules.js";
import { keptDayMoves, moveUnits, type DayMove } from "./kept-days.js";
import {
  asStored,
  builtInAfter,
  builtInFindings,
  changedSinceBuilt,
  checkTimezone,
  draftWeekState,
  planUnderCheck,
  keptDayNotes,
  withBuildRecord,
  type CheckAnswers,
  type CheckRules,
} from "./plan-under-check.js";
import {
  analysisScaffold,
  bindSessions,
  buildStoredScaffold,
  type PlannedScaffold,
} from "./scaffold.js";
import type { PlanExplanation } from "../../shared/plan-explanation.js";

/** The user's own exercises created alongside a new plan (B11). */
interface OwnExercises {
  changes: EntityChange[];
  audit: AuditEvent[];
  dataset?: ArnoldDataset;
  input?: Record<string, unknown>;
}
import {
  blockingReasons,
  refusalText,
  validateProjection,
  validatePlanVersion,
} from "./validation.js";
import { mobilityValidationIssues } from "./mobility-validation.js";
import { sparedAreaIssues, trainedItemIds } from "./spared-areas.js";
import { sparingToday } from "../../analytics/planner/protect-temp.js";
import { planRunRoutineText } from "../run/routine.js";
import { localDay } from "../run/views.js";
import { pastSessions } from "../workout/proposal.js";
import { PROGRESSION_HISTORY } from "../../analytics/progression.js";
import { addDays } from "../../analytics/period.js";
import {
  HISTORY_LOAD_MAX_AGE_DAYS,
  startLoadFromHistory,
  startLoadFromPlan,
} from "../../analytics/start-load.js";
import {
  applyEdit,
  assertMusclesKnown,
  assertWeekdays,
  buildNewPlan,
  deriveDraft,
  finalizeModel,
  loadModel,
  rebindSessions,
  settleRunAnchors,
  followWeekdayNames,
  nameWithoutDay,
  unitWeekdays,
  type DraftModel,
  DAY_NAMES,
  type EditContext,
} from "./versioning.js";

/**
 * Input of the internal entry `createFromScaffold` (Handbuch 4.6
 * "Schreiben"): a planned scaffold, the plan its picks make
 * (`buildPlanFromPicks`) and the exceptions with the user's wording. No tool
 * takes this; `create_training_plan` stays without a scaffold (I-12).
 */
export interface CreateFromScaffoldInput {
  request_id: string;
  scaffold: StoredScaffold;
  built: BuiltPlan;
  /** Said with the result: what the build changed about the picks. */
  notes?: readonly string[];
  overrides: OverrideInput[];
  origin: "manual" | "ai_proposal" | "imported" | "clone";
  /** Name of the new plan; "Trainingsplan" when absent. */
  name?: string;
  /**
   * W4-04: continue this routine (rebuild in the editor, plan rules offer)
   * instead of starting a new family.
   */
  plan_family_id?: string;
  /** W4-04: why the plan looks the way it does (proposal card). */
  explanation?: PlanExplanation;
  /**
   * The version this build replaces, for the days the user moved units to.
   * Absent: the active version of `plan_family_id`, never a draft.
   */
  previous_plan_version_id?: string;
  /** Builds and checks only; nothing is written (proposal in the setup). */
  dry_run?: boolean;
  // No caller zone (B-13, W3-09a): "today" of the check is the dataset's,
  // the same in every path.
}

type CreateTrainingPlanInput = z.infer<
  typeof PlanWriteInputs.create_training_plan
>;

/** The fields `profile_changes` may change (`PlannerProfilePatch`, A1 9.1). */
const PROFILE_CHANGE_FIELDS = new Set([
  "days_per_week",
  "strength_days_per_week",
  "training_days",
  "session_minutes",
  "run_placement",
  "priority_override",
  "split",
  "place_by_weekday",
  "supersets_allowed",
  "equipment",
  "run",
]);
const PROFILE_RUN_CHANGE_FIELDS = new Set([
  "runs_per_week",
  "long_run_weekday",
  "long_run_minutes_max",
  "long_run_minutes_firm",
]);

/**
 * W4-04: `profile_changes` changes only the fields of `PlannerProfilePatch`.
 * Any other field (goal, age, health, places …) is refused by name, never
 * dropped silently; the raw input is read because the schema strips them.
 */
function assertProfileChanges(raw: unknown): void {
  const changes =
    raw && typeof raw === "object" && "profile_changes" in raw
      ? raw.profile_changes
      : undefined;
  if (!changes || typeof changes !== "object") return;
  const refused = Object.keys(changes).filter(
    (key) => !PROFILE_CHANGE_FIELDS.has(key),
  );
  const { run, days_per_week: days } = changes as Record<string, unknown>;
  if (run && typeof run === "object")
    refused.push(
      ...Object.keys(run)
        .filter((key) => !PROFILE_RUN_CHANGE_FIELDS.has(key))
        .map((key) => `run.${key}`),
    );
  if (refused.length)
    throw planError(
      "VALIDATION_ERROR",
      "profile_changes ändert nur Tage pro Woche, Krafttage, Wochentage, Minuten je Einheit, Laufplatzierung, Vorrang, Split, Ort je Tag, Supersätze, Geräte zuhause und die Laufwerte runs_per_week, long_run_weekday, long_run_minutes_max, long_run_minutes_firm. Alles andere ändert die Einrichtung. Es wurde nichts gespeichert.",
      refused,
    );
  if (
    days !== undefined &&
    (typeof days !== "number" ||
      !Number.isInteger(days) ||
      days < 1 ||
      days > 7)
  )
    throw planError(
      "VALIDATION_ERROR",
      "profile_changes.days_per_week ist eine ganze Zahl von 1 bis 7. Es wurde nichts gespeichert.",
      ["days_per_week"],
    );
}

/**
 * The planner profile with the changes of a rebuild (`PlannerProfilePatch`,
 * A1 9.1): set fields replace, absent ones stay. Run values change only a
 * profile with running; asking for them without is refused.
 */
function withProfileChanges(
  profile: PlannerProfile,
  changes: CreateTrainingPlanInput["profile_changes"],
): PlannerProfile {
  if (!changes) return profile;
  // The equipment is already in: the setup's answers decide the place of the
  // training with it (`profileFor`).
  const { equipment: _equipment, ...patch } = changes;
  if (patch.run && profile.run === null)
    throw planError(
      "VALIDATION_ERROR",
      "Laufwerte in profile_changes gibt es nur mit Laufen in der Einrichtung. Es wurde nichts gespeichert.",
      ["run"],
    );
  const next = withProfilePatch(profile, patch);
  // Owner, 22.12.2026: the days are the user's; a gap is asked, not filled.
  if (next.problem !== null)
    throw planError(
      "VALIDATION_ERROR",
      `${next.problem} Es wurde nichts gespeichert.`,
      ["days_per_week"],
    );
  return next.profile;
}

/** A scope with its fields in `SCOPE_FIELDS` order, unset fields left out. */
function canonicalScope(scope: Finding["scope"]): Finding["scope"] {
  const out: Record<string, unknown> = {};
  for (const field of SCOPE_FIELDS)
    if (scope[field] !== undefined) out[field] = scope[field];
  // Any field outside the list keeps its place after the known ones.
  for (const [field, value] of Object.entries(scope))
    if (!(field in out) && value !== undefined) out[field] = value;
  return out as Finding["scope"];
}

/**
 * OR-78: the `value` of an exception with a quantity, cut back so it covers
 * no more than the finding's number today (`actual`). "More" follows the
 * code's direction: up (and a band exceeded above) caps at `actual`, down
 * (and a band missed below) floors at it. A value that covers less stays.
 */
function atMostToday(finding: Finding, actual: number, value: number): number {
  const quantity = QUANTITY_CODES[finding.code];
  if (quantity === undefined) return value;
  let down = quantity.direction === "down";
  if (quantity.direction === "band") {
    const band = quantity.band?.(finding.data) ?? null;
    down = band !== null && actual < band.low;
  }
  return down ? Math.max(value, actual) : Math.min(value, actual);
}

/** A finding as a validation issue (Handbuch 4.6 "Prüfen"). */
function issueOf(finding: Finding, blocking: boolean): PlanValidationIssue {
  const plan_item_id = finding.data.plan_item_id;
  const exercise_id = finding.data.exercise_id;
  return {
    code: blocking ? "PLAN_RULE_VIOLATION" : "PLAN_RULE_HINT",
    severity: blocking ? "error" : "recommendation",
    message: finding.message_de,
    session_id:
      finding.scope.session_id ?? finding.scope.run_session_id ?? null,
    plan_item_id: typeof plan_item_id === "string" ? plan_item_id : null,
    exercise_id: typeof exercise_id === "string" ? exercise_id : null,
    field: finding.code,
  };
}

/**
 * What the builder could not take as it was (OR-59 Nr. 1, 2), said in
 * plain words instead of being dropped silently.
 */
function pickWarnings(built: BuiltPlan): string[] {
  const out: string[] = [];
  const list = (ids: readonly string[]) => [...new Set(ids)].join(", ");
  if (built.unknown_pick_slot_ids.length)
    out.push(
      `Auswahl für unbekannte Plätze nicht übernommen: ${list(built.unknown_pick_slot_ids)}.`,
    );
  if (built.duplicate_pick_slot_ids.length)
    out.push(
      `Mehrfach gewählte Plätze, die erste Wahl gilt: ${list(built.duplicate_pick_slot_ids)}.`,
    );
  if (built.zero_set_pick_slot_ids.length)
    out.push(
      `Auswahl auf Plätzen ohne Sätze in dieser Woche nicht übernommen: ${list(built.zero_set_pick_slot_ids)}.`,
    );
  if (built.measure_mismatch_slot_ids.length)
    out.push(
      `Gewählte Übung wird anders gemessen als der Platz (Sekunden oder Wiederholungen); es gilt die Messart der Übung, ohne eigenen Zielwert der Übung die des Platzes. Für Wiederholungen rep_min und rep_max in der Auswahl nennen: ${list(built.measure_mismatch_slot_ids)}.`,
    );
  if (built.unfilled_slot_ids.length)
    out.push(`Plätze ohne passende Übung: ${list(built.unfilled_slot_ids)}.`);
  return out;
}

/**
 * B-01 (W3-09a): the server numbers no names in route v2 ("Drücken 2" is
 * what `session_names_numbered` blocks). Every unit of the scaffold plan
 * keeps its name; a name that two units share (compared like the edits do:
 * case, accents and punctuation aside) refuses the whole plan with the
 * name in `details`, before anything is written.
 */
function assertUniqueNames(built: BuiltPlan): void {
  const names = [
    ...built.strength.map((s) => s.session_name),
    ...built.runs.map((r) => r.session_name),
    ...built.cardio.map((c) => c.session_name),
  ];
  const key = (value: string) =>
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]/gu, "");
  const seen = new Map<string, string>();
  const twice = new Set<string>();
  for (const name of names) {
    const k = key(name);
    if (seen.has(k)) twice.add(seen.get(k)!);
    else seen.set(k, name);
  }
  if (twice.size)
    throw planError(
      "VALIDATION_ERROR",
      `Zwei Einheiten des Wochengerüsts heißen gleich (${[...twice].join(", ")}). Jede Einheit braucht einen eigenen Namen ohne Nummer. Es wurde nichts gespeichert.`,
      [...twice].map((name) => `DUPLICATE_SESSION_NAME: ${name}`),
    );
}

export interface PlanServiceOptions {
  /**
   * The rules of the plan check in route v2; tests hand in their own
   * (`evaluatePlanWith`). Production leaves it out: all six rule files.
   */
  planRules?: readonly PlanRule[];
  mode: WriteMode;
  trackerId: string;
  store: ArnoldStore;
  authorization: AuthorizationGuard;
  clock?: () => Date;
  id?: () => string;
}

/** What stands for a weight the plan leaves to the last training. */
const LAST_TRAINED = "wie zuletzt trainiert";

/** Top-level audit event per operation. */
const TOP_EVENT = {
  create_training_plan: "PLAN_CREATED",
  create_plan_version: "PLAN_DRAFT_CREATED",
  update_plan_draft: "PLAN_DRAFT_UPDATED",
  activate_training_plan: "PLAN_ACTIVATED",
  archive_plan_draft: "PLAN_DRAFT_ARCHIVED",
} as const satisfies Record<PlanWriteOperation, AuditEvent["event_type"]>;

/** A plan change becomes an entity-level audit event, where one exists. */
const CHANGE_EVENT: Partial<
  Record<
    PlanChange["kind"],
    { event: AuditEvent["event_type"]; entity: "session" | "item" }
  >
> = {
  session_added: { event: "SESSION_ADDED", entity: "session" },
  session_removed: { event: "SESSION_REMOVED", entity: "session" },
  session_renamed: { event: "SESSION_UPDATED", entity: "session" },
  session_reordered: { event: "SESSION_UPDATED", entity: "session" },
  exercise_added: { event: "PLAN_EXERCISE_ADDED", entity: "item" },
  exercise_removed: { event: "PLAN_EXERCISE_REMOVED", entity: "item" },
  exercise_replaced: { event: "PLAN_EXERCISE_REPLACED", entity: "item" },
};

/**
 * Arnold's start weights for the draft of the caller's open setup (OBP-005):
 * which draft that is, and the estimate for one of its positions (null when
 * Arnold has none). Handed in by the onboarding service, which owns the
 * profile; the plan service never reads the setup itself.
 */
export type DraftStartLoads = {
  estimate: (item: ArnoldPlanItem, exercise: ArnoldExercise) => number | null;
  /** Repetitions the user's own figures allow for it; null = as they are. */
  reps?: (item: ArnoldPlanItem) => { rep_min: number; rep_max: number } | null;
};
export type DraftStartLoadsProvider = (
  context: unknown,
) => Promise<DraftStartLoads | null>;

export class TrainingPlanService {
  readonly mode: WriteMode;
  private startLoads: DraftStartLoadsProvider | null = null;

  /**
   * Lets edits of a draft fill unknown weights with Arnold's estimate from the
   * answers of the setup (replace, add, estimate_plan_loads). Set once by the
   * onboarding
   * service that shares this plan service.
   */
  useDraftStartLoads(provider: DraftStartLoadsProvider) {
    this.startLoads = provider;
  }
  private leftoverCleanup:
    ((created: string, context: unknown) => Promise<void>) | null = null;
  /**
   * What a new draft leaves behind: the setup side archives its own proposals
   * nobody took up. Set once by the onboarding service; never fails a write.
   */
  useLeftoverCleanup(
    cleanup: (created: string, context: unknown) => Promise<void>,
  ) {
    this.leftoverCleanup = cleanup;
  }
  /** W3-06: the caller's planner profile, supplied by the setup side. */
  private profileSource: PlannerProfileSource | null = null;
  /**
   * Hands in the supplier of the planner profile (Handbuch 4.6, OR-55 F10).
   * Set once where the service is built; the plan service never reads the
   * setup itself. Planner v2 only (W3-07a reads it).
   */
  usePlannerProfileSource(source: PlannerProfileSource) {
    this.profileSource = source;
  }
  /** UX-008: adjustments for a while, on the same store and identity. */
  readonly adjustments: PlanAdjustmentService;

  constructor(private options: PlanServiceOptions) {
    this.mode = options.mode;
    this.adjustments = new PlanAdjustmentService(this, {
      trackerId: options.trackerId,
      store: options.store,
      clock: options.clock,
      id: options.id,
    });
    if (this.mode !== "disabled" && this.mode !== options.store.kind)
      throw planError(
        "PERMISSION_DENIED",
        "Schreibmodus passt nicht zum Speicher.",
      );
  }

  /** The verified principal, or a refusal. Capabilities always fail closed. */
  async actor(
    context: unknown,
    permission: Permission = "write",
  ): Promise<Actor> {
    if (this.mode === "disabled")
      throw planError("PERMISSION_DENIED", "Planänderungen sind deaktiviert.");
    const actor = await this.options.authorization.authorize(
      this.options.trackerId,
      permission,
      context,
    );
    if (!actor?.verified || !actor.subject)
      throw planError(
        "AUTH_REQUIRED",
        "Geprüfte Nutzeridentität erforderlich.",
      );
    if (
      actor.trackerId !== this.options.trackerId ||
      !actor.permissions.includes(permission) ||
      actor.kind !== (this.mode === "database" ? "authenticated" : "fixture")
    )
      throw planError(
        "PERMISSION_DENIED",
        "Keine Berechtigung für diesen Tracker oder Vorgang.",
      );
    return actor;
  }

  private now() {
    return (this.options.clock?.() ?? new Date()).toISOString();
  }

  /**
   * The validation of a projected version (Handbuch 4.6 "Prüfen"): the
   * structural findings, the hints for its mobility sessions (ARN-MOB) and
   * the plan check. `evaluatePlan` runs on every version: its hard findings
   * and open overridable ones become `PLAN_RULE_VIOLATION` errors (so
   * `valid`/`activatable` are false), hints become `PLAN_RULE_HINT`
   * recommendations, and `findings`/`rule_mode` carry the full result.
   */
  private checked(
    version: TrainingPlanVersion,
    dataset: ArnoldDataset,
    base: PlanValidationResult = validateProjection(
      version,
      this.catalog(dataset),
      {},
    ),
    rules: CheckRules | null = null,
  ): PlanValidationResult {
    // Fail closed: never check without the rule inputs.
    if (rules === null) throw plannerFailed();
    const evaluation = this.evaluate(version, dataset, rules);
    const areas = rules.spared ?? [];
    const extra = [
      ...mobilityValidationIssues(version, dataset, { protectedAreas: areas }),
      ...sparedAreaIssues(version, dataset.exercises, areas, evaluation.mode),
    ];
    const blocking = (f: Finding) =>
      f.class === "hard" || (f.class === "overridable" && f.status === "open");
    const violations = evaluation.findings
      .filter(blocking)
      .map((f) => issueOf(f, true));
    const hints = evaluation.findings
      .filter((f) => f.class === "hint")
      .map((f) => issueOf(f, false));
    return {
      ...base,
      valid: base.valid && violations.length === 0,
      activatable: base.activatable && violations.length === 0,
      errors: [...base.errors, ...violations],
      warnings: [
        ...base.warnings,
        ...extra.filter((i) => i.severity === "warning"),
      ],
      recommendations: [
        ...base.recommendations,
        ...extra.filter((i) => i.severity === "recommendation"),
        ...hints,
      ],
      findings: evaluation.findings,
      rule_mode: evaluation.mode,
    };
  }

  /** `evaluatePlan` over one version (route v2); a failure is PLANNER_FAILED. */
  private evaluate(
    version: TrainingPlanVersion,
    dataset: ArnoldDataset,
    rules: CheckRules,
  ): EvaluationResult {
    const planned = rules.scaffold?.kind === "planned" ? rules.scaffold : null;
    let result: EvaluationResult;
    try {
      result = evaluatePlanWith(
        this.options.planRules ?? PLAN_RULE_SET,
        planUnderCheck(version, rules, dataset.exercises),
        rules.scaffold,
        planned ? sparingToday(planned.profile, rules.spared) : rules.profile,
        // Analysis mode takes no exceptions (Handbuch 4.6, AB-37).
        planned ? rules.overrides : [],
        rules.context,
      );
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw plannerFailed();
    }
    // B-19 (W3-09a): the scope of a finding in the fixed field order
    // (`SCOPE_FIELDS`), so writing and reading the same plan give the same
    // JSON whatever order a rule or a stored exception brought.
    return {
      ...result,
      findings: result.findings.map((finding) => ({
        ...finding,
        scope: canonicalScope(finding.scope),
      })),
    };
  }

  /** The findings of a version judged as Arnold's own build. */
  private buildFindings(
    dataset: ArnoldDataset,
    plan: ArnoldPlanVersion,
    answers: CheckAnswers,
  ) {
    const rules = this.rulesFor(dataset, plan, dataset.planItems, answers);
    if (rules?.scaffold?.kind !== "planned") return [];
    return this.evaluate(projectVersion(dataset, plan), dataset, {
      ...rules,
      context: { ...rules.context, user_changed: false },
    }).findings;
  }

  /** The hard ones of `buildFindings`, as keys. */
  private hardFindings(
    dataset: ArnoldDataset,
    plan: ArnoldPlanVersion,
    answers: CheckAnswers,
  ): string[] {
    return this.buildFindings(dataset, plan, answers)
      .filter((f) => f.class === "hard")
      .map(findingKey);
  }

  /**
   * A plan of its own has no scaffold, so nothing would hold what the build
   * broke: such a draft is not copied into one until it is fixed.
   */
  private assertNothingBuiltIn(
    dataset: ArnoldDataset,
    source: ArnoldPlanVersion,
    answers: CheckAnswers,
  ) {
    if (source.status === "active") return;
    const builtIn = this.builtInOf(dataset, source, answers);
    if (!builtIn.length) return;
    const projected = projectVersion(dataset, source);
    const reasons = blockingReasons(
      projected,
      this.checked(
        projected,
        dataset,
        undefined,
        this.rulesFor(dataset, source, dataset.planItems, answers),
      ),
    ).filter(({ code }) => builtIn.some((key) => key.startsWith(`${code}|`)));
    throw planError(
      "PLAN_INVALID",
      `${refusalText("Aus diesem Entwurf entsteht noch kein eigener Plan.", reasons)} Behebe das zuerst im Entwurf und kopiere ihn dann. Es wurde nichts gespeichert.`,
      reasons.map(({ code, text }) => `PLAN_RULE_VIOLATION: ${code}: ${text}`),
    );
  }

  /** What is built in to a stored version: recorded, or all of an untouched build. */
  private builtInOf(
    dataset: ArnoldDataset,
    plan: ArnoldPlanVersion,
    answers: CheckAnswers,
  ): readonly string[] {
    return (
      builtInFindings(plan) ??
      (changedSinceBuilt(plan, dataset.plans)
        ? []
        : this.hardFindings(dataset, plan, answers))
    );
  }

  /**
   * The planner profile for the check in route v2, resolved before the
   * synchronous `checked` (OR-55 F16). Without
   * a supplier route v2 fails closed (OR-59 Nr. 6); a profile that lacks
   * required answers counts as none (the four profile rules fall away).
   * A failing supplier fails the call, it never turns into "no profile".
   */
  private async checkAnswers(context: unknown): Promise<CheckAnswers> {
    if (!this.profileSource) throw plannerFailed();
    let found;
    try {
      found = await this.profileSource.profileFor(context);
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw planError(
        "PERMISSION_DENIED",
        "Die Einrichtung zu diesem Plan ist nicht zugänglich.",
      );
    }
    return {
      profile: found !== null && found.ok ? found.profile : null,
      spared: found?.spared ?? null,
    };
  }

  /** The areas the user spares today; null without a setup (unknown). */
  async sparedToday(context: unknown): Promise<CheckAnswers["spared"]> {
    return (await this.checkAnswers(context)).spared;
  }

  /** What an adjustment for a while needs of the setup; null: unknown. */
  async adjustmentAnswers(context: unknown) {
    const { spared, profile } = await this.checkAnswers(context);
    return { spared, level: profile?.strength_level ?? null };
  }

  /**
   * The fifth parameter of `checked` for one version (Handbuch 4.6): scaffold
   * and exceptions from the plan row, `slot_id` from the position rows (in
   * the write path the rows of the model that is not stored yet), the week
   * of the check from `plannerStateFor` in the dataset's time zone (a
   * draft: the whole week of its start, `draftWeekState`).
   */
  private rulesFor(
    dataset: ArnoldDataset,
    plan: ArnoldPlanVersion,
    items: readonly ArnoldPlanItem[],
    answers: CheckAnswers,
  ): CheckRules | null {
    // Stored key order in both paths: the write path checks the model before
    // it passes through jsonb, the read path what came back (asStored).
    const scaffold = asStored(plan.week_scaffold ?? null);
    const slot_ids = new Map<string, string>();
    for (const item of items)
      if (
        item.plan_version_id === plan.plan_version_id &&
        item.status === "active" &&
        item.slot_id !== undefined
      )
        slot_ids.set(item.plan_item_id, item.slot_id);
    let week_state: CheckContext["week_state"] = null;
    if (scaffold?.kind === "planned") {
      // B-13: one zone from the dataset in every path (write, read,
      // validate, activate); a zone the caller states does not count.
      const zone = checkTimezone(dataset);
      const now = new Date(this.now());
      try {
        const state = plannerStateFor({
          template: scaffold.template,
          profile: scaffold.profile,
          dataset,
          timezone: zone,
          now,
          plan_start_local: localDay(
            plan.activated_at_utc ?? now.toISOString(),
            zone,
          ),
        });
        // B-12: a draft (also the one being activated) is checked against
        // the whole week of its start, never the rest of it from today; an
        // active version keeps the current week.
        week_state =
          plan.status === "draft"
            ? draftWeekState(state, scaffold.profile)
            : state;
      } catch {
        throw plannerFailed();
      }
    }
    return {
      scaffold,
      overrides: asStored([...(plan.overrides ?? [])]),
      slot_ids,
      context: {
        week_state,
        version_state: plan.status === "draft" ? "draft" : "active",
        hints_already_reported: [],
        user_changed: changedSinceBuilt(plan, dataset.plans),
        built_in_findings: [...(builtInFindings(plan) ?? [])],
        trained_item_ids: trainedItemIds(dataset, plan, items),
      },
      profile: asStored(answers.profile),
      spared: answers.spared,
    };
  }

  /** `rulesFor` for a stored version, with the profile resolved first. */
  private async storedRules(
    dataset: ArnoldDataset,
    plan: ArnoldPlanVersion,
    context: unknown,
  ): Promise<CheckRules | null> {
    const answers = await this.checkAnswers(context);
    return this.rulesFor(dataset, plan, dataset.planItems, answers);
  }

  private newId(): string {
    return this.options.id?.() ?? crypto.randomUUID();
  }

  private catalog(dataset: ArnoldDataset): ReadonlyMap<string, ArnoldExercise> {
    return new Map(dataset.exercises.map((row) => [row.exercise_id, row]));
  }

  private limitsFor(version: TrainingPlanVersion): PlanSchemaLimit[] {
    return PLAN_SCHEMA_LIMITS.filter(
      (limit) =>
        limit !== "EMPTY_SESSION_NOT_PERSISTABLE" ||
        version.sessions.some(
          (session) => !session.exercises.some((e) => e.status === "active"),
        ),
    );
  }

  /* ------------------------------------------------------------------ reads */

  /** One version, projected. Without an id: the active plan, else the newest draft. */
  async getPlan(
    input: { plan_version_id?: string; include_removed?: boolean } = {},
    actorContext?: unknown,
  ): Promise<{
    plan: TrainingPlanVersion;
    validation: PlanValidationResult | null;
  }> {
    return (await this.getPlanForChat(input, actorContext)).result;
  }

  /**
   * The same version, and what belongs around its runs in words for the chat
   * ("" for a plan without a run routine). One read for both.
   */
  async getPlanForChat(
    input: { plan_version_id?: string; include_removed?: boolean } = {},
    actorContext?: unknown,
  ): Promise<{
    result: {
      plan: TrainingPlanVersion;
      validation: PlanValidationResult | null;
    };
    run_routines: string;
  }> {
    const dataset = hideTemporary(await this.options.store.read());
    const plan = input.plan_version_id
      ? findPlan(dataset, input.plan_version_id)
      : (activePlan(dataset) ?? draftPlans(dataset)[0]);
    if (!plan)
      throw planError(
        input.plan_version_id ? "PLAN_VERSION_NOT_FOUND" : "PLAN_NOT_FOUND",
        input.plan_version_id
          ? "Diese Planversion existiert nicht."
          : "Für diesen Tracker ist noch kein Trainingsplan hinterlegt.",
      );
    const version = projectVersion(dataset, plan, {
      includeRemoved: input.include_removed,
    });
    return {
      result: {
        plan: version,
        validation:
          plan.status === "draft"
            ? this.checked(
                version,
                dataset,
                undefined,
                await this.storedRules(dataset, plan, actorContext),
              )
            : null,
      },
      run_routines: planRunRoutineText(
        plan.week_scaffold,
        version.run_sessions,
      ),
    };
  }

  async list(
    input: {
      statuses?: readonly ArnoldPlanVersion["status"][];
      plan_family_id?: string;
    } = {},
  ): Promise<TrainingPlanList> {
    const dataset = hideTemporary(await this.options.store.read());
    const families = projectFamilies(dataset)
      .filter(
        (family) =>
          !input.plan_family_id ||
          family.plan_family_id === input.plan_family_id,
      )
      .map((family) => ({
        ...family,
        versions: family.versions.filter(
          (version) =>
            !input.statuses || input.statuses.includes(version.status),
        ),
      }))
      .filter((family) => family.versions.length > 0);
    const active = activePlan(dataset);
    const activeProjection = active ? projectVersion(dataset, active) : null;
    const listed = new Set(
      families.flatMap((f) => f.versions.map((v) => v.plan_version_id)),
    );
    return {
      plan_contract: PLAN_CONTRACT,
      active_plan_version_id: active?.plan_version_id ?? null,
      families,
      changes_vs_active: activeProjection
        ? Object.fromEntries(
            dataset.plans
              .filter(
                (plan) =>
                  listed.has(plan.plan_version_id) &&
                  plan.plan_version_id !== active?.plan_version_id,
              )
              .map((plan) => [
                plan.plan_version_id,
                diffVersions(projectVersion(dataset, plan), activeProjection)
                  .length,
              ]),
          )
        : {},
      total_versions: families.reduce(
        (total, family) => total + family.versions.length,
        0,
      ),
    };
  }

  async validate(
    input: {
      plan_version_id: string;
      timezone?: string;
    },
    actorContext?: unknown,
  ): Promise<PlanValidationResult> {
    const dataset = hideTemporary(await this.options.store.read());
    const result = validatePlanVersion(dataset, input.plan_version_id, {});
    const plan = findPlan(dataset, input.plan_version_id);
    if (!result || !plan)
      throw planError(
        "PLAN_VERSION_NOT_FOUND",
        "Diese Planversion existiert nicht.",
      );
    return this.checked(
      projectVersion(dataset, plan),
      dataset,
      result,
      await this.storedRules(dataset, plan, actorContext),
    );
  }

  async compare(
    input: {
      from_plan_version_id: string;
      to_plan_version_id: string;
    },
    actorContext?: unknown,
  ): Promise<PlanVersionComparison> {
    const stored = await this.options.store.read();
    const dataset = hideTemporary(stored);
    const from = findPlan(dataset, input.from_plan_version_id);
    const to = findPlan(dataset, input.to_plan_version_id);
    if (!from || !to)
      throw planError(
        "PLAN_VERSION_NOT_FOUND",
        "Mindestens eine der beiden Planversionen existiert nicht.",
      );
    const notes = keptDayNotes(to);
    const adjustments =
      from.status === "active" &&
      to.status === "draft" &&
      currentAdjustments(stored, new Date(this.now())).length
        ? carryAdjustments(
            stored,
            to,
            this.now(),
            () => "preview",
            await this.sparedToday(actorContext),
          ).map((c) => c.effect)
        : [];
    const comparison = comparePlanVersions(
      projectVersion(dataset, from),
      projectVersion(dataset, to),
      {
        from: summarizeVersion(dataset, from),
        to: summarizeVersion(dataset, to),
      },
    );
    return {
      ...comparison,
      // Without a weight in the plan the training proposes the last one: a
      // gap would be the wrong thing to show.
      changes: comparison.changes.map((c) =>
        c.field === "target_load_kg" &&
        c.after === null &&
        c.exercise_id !== null &&
        pastSessions(dataset, c.exercise_id, {}, PROGRESSION_HISTORY).some(
          (s) => !s.lighter && s.sets.some((set) => set.load_kg !== null),
        )
          ? {
              ...c,
              after: LAST_TRAINED,
              label: c.label.replace(/nicht gesetzt$/, LAST_TRAINED),
            }
          : c,
      ),
      ...(notes.length ? { kept_days: [...notes] } : {}),
      ...(adjustments.length ? { adjustments } : {}),
    };
  }

  /** Everything the editor needs for one render. */
  async context(
    input: { plan_version_id?: string } = {},
    actorContext?: unknown,
  ): Promise<PlanContext> {
    const dataset = hideTemporary(await this.options.store.read());
    let canWrite = false;
    try {
      await this.actor(actorContext);
      canWrite = true;
    } catch {
      /* capabilities fail closed */
    }
    const active = activePlan(dataset);
    const drafts = draftPlans(dataset);
    // Without an explicit id the editor opens on the *active* plan, never on a
    // draft: the user's starting point is what they train by today. Open drafts
    // are offered separately, so "Bearbeiten" continues one instead of creating
    // another.
    const selected = input.plan_version_id
      ? findPlan(dataset, input.plan_version_id)
      : (active ?? drafts[0]);
    if (input.plan_version_id && !selected)
      throw planError(
        "PLAN_VERSION_NOT_FOUND",
        "Diese Planversion existiert nicht.",
      );
    const version = selected ? projectVersion(dataset, selected) : null;
    const planner = {
      slots: await this.editorSlotsFor(dataset, actorContext),
      planner_route: "v2" as const,
    };
    return {
      plan_contract: PLAN_CONTRACT,
      tracker_id: dataset.config.tracker_id,
      schema_version: ARNOLD_SCHEMA_VERSION,
      plan: version,
      active_plan_version_id: active?.plan_version_id ?? null,
      drafts: drafts.map((plan) => summarizeVersion(dataset, plan)),
      families: projectFamilies(dataset),
      exercises: exerciseOptions(dataset),
      validation:
        version && selected && version.status === "draft"
          ? this.checked(
              version,
              dataset,
              undefined,
              await this.storedRules(dataset, selected, actorContext),
            )
          : null,
      write_mode: this.mode,
      can_write: canWrite,
      schema_limits: version
        ? this.limitsFor(version)
        : [...PLAN_SCHEMA_LIMITS].filter(
            (limit) => limit !== "EMPTY_SESSION_NOT_PERSISTABLE",
          ),
      generated_at: this.now(),
      ...planner,
    };
  }

  /**
   * W4-04 (route v2): the places of the week scaffold from the caller's
   * current planner profile (mode `rebuild`, the scaffold a rebuild would
   * write), each with at most eight candidates. No usable profile, the
   * user's own plan or a template that needs input or has a conflict give
   * no places; a failing supplier fails the call (closed), a throwing
   * planner is PLANNER_FAILED.
   */
  private async editorSlotsFor(
    dataset: ArnoldDataset,
    actorContext: unknown,
  ): Promise<EditorSlot[]> {
    const { profile } = await this.checkAnswers(actorContext);
    if (profile === null || profile.path !== "arnold_plan") return [];
    const catalog = catalogForPlanner(dataset);
    const now = new Date(this.now());
    try {
      const build = buildStoredScaffold({
        profile,
        mode: "rebuild",
        catalog,
        plan_start_local: localDay(now.toISOString(), checkTimezone(dataset)),
        now,
      });
      return build.status === "ok" ? editorSlots(build.scaffold, catalog) : [];
    } catch {
      throw plannerFailed();
    }
  }

  /* ----------------------------------------------------------------- writes */

  async execute(
    operation: PlanWriteOperation,
    raw: unknown,
    context?: unknown,
  ): Promise<PlanWriteResponse> {
    const response = await this.write(operation, raw, context);
    const created = response.result?.plan?.version.plan_version_id;
    if (
      created &&
      (operation === "create_training_plan" ||
        operation === "create_plan_version") &&
      // The setup clears up after its own proposals itself.
      !response.request_id.startsWith("onb-plan-")
    )
      await this.leftoverCleanup?.(created, context);
    return response;
  }

  private async write(
    operation: PlanWriteOperation,
    raw: unknown,
    context?: unknown,
  ): Promise<PlanWriteResponse> {
    const requestId =
      raw &&
      typeof raw === "object" &&
      "request_id" in raw &&
      typeof raw.request_id === "string"
        ? raw.request_id
        : "";
    try {
      const actor = await this.actor(context);
      const input = (() => {
        try {
          return PlanWriteInputs[operation].parse(raw);
        } catch (error) {
          throw this.inputError(operation, raw, error);
        }
      })();
      // W4-04 (route v2): picks, exceptions or profile changes make a new
      // plan from the week scaffold, through the one way of scaffold plans.
      if (operation === "create_training_plan") {
        const create = input as CreateTrainingPlanInput;
        if (
          create.picks !== undefined ||
          create.overrides !== undefined ||
          create.profile_changes !== undefined
        )
          return await this.rebuild(create, raw, context);
      }
      const startLoads = await this.draftStartLoads(operation, context);
      // Route v2: the profile for the check, before the transaction.
      const answers = await this.checkAnswers(context);
      const outcome = await commitWrite<PlanWriteResult>({
        trackerId: this.options.trackerId,
        store: this.options.store,
        requestId: input.request_id,
        fingerprint: fingerprint({ operation, input }),
        actorSubject: actor.subject,
        clock: this.options.clock ?? (() => new Date()),
        build: (dataset, now) =>
          this.build(
            operation,
            input,
            hideTemporary(dataset),
            actor,
            now,
            startLoads,
            answers,
            dataset,
          ),
      });
      return PlanWriteResponseSchema.parse({
        ok: true,
        operation,
        request_id: input.request_id,
        replayed: outcome.replayed,
        result: outcome.result,
        error: null,
      });
    } catch (error) {
      const failure = toPlanError(error);
      return {
        ok: false,
        operation,
        request_id: requestId,
        replayed: false,
        result: null,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
          details: failure.details,
          recovery: recoveryFor(failure.code, failure.retryable),
        },
      };
    }
  }

  /**
   * Route v2 (PB-09, W3-07c): a cardio edit whose minutes, intensity or kind
   * the contract refuses is `CARDIO_EDIT_INVALID`, so the caller learns which
   * edit to fix. Everything else keeps the shape error.
   */
  private inputError(
    operation: PlanWriteOperation,
    raw: unknown,
    error: unknown,
  ): unknown {
    if (operation !== "update_plan_draft" || !(error instanceof z.ZodError))
      return error;
    const edits =
      raw && typeof raw === "object" && "edits" in raw ? raw.edits : null;
    if (!Array.isArray(edits)) return error;
    const cardio = error.issues.filter((issue) => {
      const [root, index] = issue.path;
      if (root !== "edits" || typeof index !== "number") return false;
      const edit: unknown = edits[index];
      return (
        !!edit &&
        typeof edit === "object" &&
        "type" in edit &&
        (edit.type === "add_cardio_session" ||
          edit.type === "update_cardio_session")
      );
    });
    if (!cardio.length) return error;
    return planError(
      "CARDIO_EDIT_INVALID",
      "Die Cardio-Einheit ist ungültig: Minuten 10 bis 90, Intensität easy, moderate oder hard, Art bike, cross_trainer, rowing, walking oder other.",
      cardio.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
    );
  }

  /**
   * W4-04 (route v2): the rebuild of `create_training_plan` with `picks`,
   * `overrides` or `profile_changes` (Handbuch 4.6, R-F13-04, R-F85-04).
   * The scaffold comes from the caller's current planner profile plus the
   * allowed profile changes, in mode `rebuild`; the plan from
   * `buildPlanFromPicks`; the write from `createFromScaffold`. There is no
   * second way to build. The server sets `slot_id` and the cardio sessions
   * of the new scaffold; the draft is stored with findings (only activation
   * blocks). Nothing in the input names a scaffold (I-12).
   */
  private async rebuild(
    input: CreateTrainingPlanInput,
    raw: unknown,
    context: unknown,
  ): Promise<PlanWriteResponse> {
    if (input.sessions.length)
      throw planError(
        "VALIDATION_ERROR",
        "Mit picks baut Arnold die Einheiten selbst aus dem Wochengerüst; sessions leer lassen. Es wurde nichts gespeichert.",
      );
    if (input.custom_exercises?.length)
      throw planError(
        "VALIDATION_ERROR",
        "custom_exercises gibt es nur in einem Plan ohne Wochengerüst. Hier die eigene Übung zuerst mit create_exercise anlegen (mit primary_muscles) und ihre exercise_id in picks für den Platz angeben. Es wurde nichts gespeichert.",
      );
    if (input.origin === "imported")
      throw planError(
        "VALIDATION_ERROR",
        "Ein importierter Plan hat kein Wochengerüst und nimmt keine picks, overrides oder profile_changes. Es wurde nichts gespeichert.",
      );
    assertProfileChanges(raw);
    if (!this.profileSource) throw plannerFailed();
    let found;
    try {
      found = await this.profileSource.profileFor(context, {
        ...(input.profile_changes?.equipment === undefined
          ? {}
          : { equipment: input.profile_changes.equipment }),
      });
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw planError(
        "PERMISSION_DENIED",
        "Die Einrichtung zu diesem Plan ist nicht zugänglich.",
      );
    }
    if (found === null)
      throw planError(
        "VALIDATION_ERROR",
        "Ohne abgeschlossene Einrichtung gibt es kein Wochengerüst. Erst die Einrichtung abschließen. Es wurde nichts gespeichert.",
      );
    if (!found.ok)
      throw planError(
        "VALIDATION_ERROR",
        "Für das Wochengerüst fehlen Angaben aus der Einrichtung. Es wurde nichts gespeichert.",
        found.missing,
      );
    const profile = withProfileChanges(found.profile, input.profile_changes);
    if (profile.path !== "arnold_plan")
      throw planError(
        "VALIDATION_ERROR",
        "Ein eigener Plan hat kein Wochengerüst: ohne picks, overrides und profile_changes anlegen. Es wurde nichts gespeichert.",
      );
    const dataset = hideTemporary(await this.options.store.read());
    if (
      input.plan_family_id !== undefined &&
      !dataset.plans.some((p) => p.plan_family_id === input.plan_family_id)
    )
      throw planError("PLAN_NOT_FOUND", "Diese Planfamilie existiert nicht.");
    const catalog = catalogForPlanner(dataset);
    const now = new Date(this.now());
    let scaffold: PlannedScaffold;
    let built: BuiltPlan;
    const notes: string[] = [];
    try {
      const build = buildStoredScaffold({
        profile,
        mode: "rebuild",
        catalog,
        // Place ids hang on the template only, never on the date (4.6).
        plan_start_local: localDay(now.toISOString(), checkTimezone(dataset)),
        now,
      });
      if (build.status === "needs_input")
        throw planError(
          "VALIDATION_ERROR",
          "Für das Wochengerüst fehlen Angaben. Es wurde nichts gespeichert.",
          build.template.missing,
        );
      if (build.status === "conflict")
        throw planError(
          "VALIDATION_ERROR",
          `Mit diesen Angaben lässt sich keine Woche nach den Regeln bauen: ${build.template.conflicts.map((c) => c.detail_de).join(" ")} Den Nutzer fragen, was sich ändern soll, und es als profile_changes mitgeben. Es wurde nichts gespeichert.`,
          build.template.conflicts.flatMap((c) => [c.code, ...c.options_de]),
        );
      if (build.status !== "ok") throw plannerFailed();
      scaffold = build.scaffold;
      const picks = input.picks ?? [];
      assertMusclesKnown(
        dataset.exercises,
        picks.map((pick) => pick.exercise_id),
      );
      built = easePullUps(
        buildPlanFromPicks(scaffold, picks, catalog),
        scaffold,
        catalog,
        found.known_pull_up,
        new Set(
          picks
            .filter((pick) => pick.rep_min != null || pick.rep_max != null)
            .map((pick) => pick.slot_id),
        ),
        shownPullUps(dataset),
        (slotId, from, to) => {
          if (
            !picks.some((p) => p.slot_id === slotId && p.exercise_id === from)
          )
            return;
          const name = (id: string) =>
            catalog.find((e) => e.exercise_id === id)?.name_de ?? id;
          notes.push(
            `„${name(from)}“ wurde durch „${name(to)}“ ersetzt, weil ${found.known_pull_up ? "die genannte Klimmzug-Zahl dafür nicht reicht" : "nicht bekannt ist, ob der Nutzer Klimmzüge schafft"}. Das dem Nutzer sagen. Will er die Übung trotzdem, sie im Entwurf mit replace_plan_exercise einsetzen.`,
          );
        },
      );
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw plannerFailed();
    }
    if (built.repeated_exercise_slot_ids.length)
      throw planError(
        "VALIDATION_ERROR",
        "Eine Übung steht zweimal in derselben Einheit. Für jeden Platz eine andere Übung wählen. Es wurde nichts gespeichert.",
        built.repeated_exercise_slot_ids.map(
          (id) => `repeated_exercise: ${id}`,
        ),
      );
    return this.createFromScaffold(
      {
        request_id: input.request_id,
        scaffold,
        built,
        ...(notes.length ? { notes } : {}),
        overrides: input.overrides ?? [],
        origin: input.origin ?? "manual",
        name: input.name,
        ...(input.plan_family_id === undefined
          ? {}
          : { plan_family_id: input.plan_family_id }),
        ...(input.explanation === undefined
          ? {}
          : { explanation: input.explanation }),
      },
      context,
      await this.draftStartLoads("create_training_plan", context),
    );
  }

  /**
   * Internal entry (no tool, Handbuch 4.6 "Schreiben"): writes a draft from
   * a planned scaffold and the plan its picks make, in one `commitWrite`
   * transaction with version, scaffold and bindings, positions with
   * `slot_id`, runs with placement and race flag, own cardio sessions and
   * exceptions, audit and receipt. With `dry_run` it builds and checks the
   * same way against the data as read and writes nothing. A repeated
   * `request_id` returns the stored receipt without checking again.
   *
   * Like every draft, it is saved with findings; only activation blocks.
   * Mobility routines of the scaffold are written with the exercises the
   * build chose (`BuiltMobilitySession.exercise_ids`); warm-up blocks are
   * not routines of their own and stay out.
   */
  async createFromScaffold(
    input: CreateFromScaffoldInput,
    context?: unknown,
    /** Estimates for weights nobody stated; the setup fills in its own. */
    startLoads: DraftStartLoads | null = null,
  ): Promise<PlanWriteResponse> {
    const operation = "create_training_plan" as const;
    const requestId =
      typeof input?.request_id === "string" ? input.request_id : "";
    try {
      const actor = await this.actor(context);

      if (!this.profileSource) throw plannerFailed();
      if (!requestId.trim())
        throw planError("VALIDATION_ERROR", "request_id fehlt.");
      if (input.scaffold?.kind !== "planned")
        throw planError(
          "VALIDATION_ERROR",
          "Ein Plan aus dem Wochengerüst braucht ein geplantes Gerüst.",
        );
      const scaffold = input.scaffold;
      if (input.dry_run) {
        const dataset = hideTemporary(await this.options.store.read());
        const built = this.buildFromScaffold(
          input,
          scaffold,
          dataset,
          actor,
          this.now(),
          startLoads,
        );
        return PlanWriteResponseSchema.parse({
          ok: true,
          operation,
          request_id: requestId,
          replayed: false,
          result: built.result,
          error: null,
        });
      }
      const outcome = await commitWrite<PlanWriteResult>({
        trackerId: this.options.trackerId,
        store: this.options.store,
        requestId,
        // B-17 (W3-09a): the request is the profile (inputs_hash and the
        // planner's versions), the plan its picks make, the exceptions and
        // the name; not the scaffold object, which carries its build time
        // and the week it was built in. A scaffold rebuilt from the same
        // profile for a repeated request_id replays the stored receipt.
        fingerprint: fingerprint({
          operation: "create_from_scaffold",
          inputs_hash: scaffold.inputs_hash,
          versions: [
            scaffold.planner_version,
            scaffold.rules_version,
            scaffold.session_time_version,
          ],
          built: input.built,
          overrides: input.overrides,
          origin: input.origin,
          name: input.name ?? null,
          ...(input.plan_family_id === undefined
            ? {}
            : { plan_family_id: input.plan_family_id }),
          ...(input.explanation === undefined
            ? {}
            : { explanation: input.explanation }),
        }),
        actorSubject: actor.subject,
        clock: this.options.clock ?? (() => new Date()),
        build: (dataset, now) =>
          this.buildFromScaffold(
            input,
            scaffold,
            hideTemporary(dataset),
            actor,
            now,
            startLoads,
          ),
      });
      return PlanWriteResponseSchema.parse({
        ok: true,
        operation,
        request_id: requestId,
        replayed: outcome.replayed,
        result: outcome.result,
        error: null,
      });
    } catch (error) {
      const failure = toPlanError(error);
      return {
        ok: false,
        operation,
        request_id: requestId,
        replayed: false,
        result: null,
        error: {
          code: failure.code,
          message: failure.message,
          retryable: failure.retryable,
          details: failure.details,
          recovery: recoveryFor(failure.code, failure.retryable),
        },
      };
    }
  }

  /**
   * Puts the sessions of a new build on the days the user gave them in the
   * version before. They are the user's choice, so only what this build broke
   * on its own locks. A week the user never saw (another session makes room)
   * is taken only when it breaks nothing. Records both in the scaffold and returns
   * what the user is told.
   */
  private keepDays(
    input: CreateFromScaffoldInput,
    dataset: ArnoldDataset,
    model: DraftModel,
    profile: PlannerProfile,
    ctx: EditContext,
    now: string,
  ): string[] {
    // A draft left lying was never the user's plan: only the active version,
    // or the one the caller names.
    const previous =
      input.previous_plan_version_id !== undefined
        ? findPlan(dataset, input.previous_plan_version_id)
        : dataset.plans.find(
            (p) =>
              p.status === "active" &&
              p.plan_family_id === input.plan_family_id,
          );
    const { groups, dropped } = previous
      ? keptDayMoves(model, previous, projectVersion(dataset, previous))
      : { groups: [], dropped: [] };
    const move = (target: DraftModel, moves: readonly DayMove[]) => {
      const before = unitWeekdays(target);
      moveUnits(target, moves, ctx);
      settleRunAnchors(target, before);
      followWeekdayNames(target, before);
      finalizeModel(target, now);
    };
    const findings = (of: DraftModel, codes: readonly string[] = []) =>
      this.buildFindings(this.candidateDataset(dataset, of), of.plan, {
        profile,
        spared: null,
      })
        .filter((f) => f.class === "hard" || codes.includes(f.code))
        .map(findingKey);
    const builtIn = findings(model);
    const taken: DayMove[] = [];
    for (const { moves } of groups.filter((g) => g.asBefore)) {
      move(model, moves);
      taken.push(...moves);
    }
    for (const { moves } of groups.filter((g) => !g.asBefore)) {
      const trial = structuredClone(model);
      move(trial, moves);
      const legs = ["heavy_legs_back_to_back"];
      const before = findings(model, legs);
      if (findings(trial, legs).every((key) => before.includes(key))) {
        move(model, moves);
        taken.push(...moves);
      } else
        dropped.push(
          ...moves
            .filter((m) => m.wished)
            .map((m) => ({
              name: nameWithoutDay(model.sessionNames.get(m.session_id)!),
              weekday: m.weekday,
            })),
        );
    }
    const list = (items: readonly { name: string; weekday: number }[]) =>
      items
        .slice(0, 3)
        .map(
          ({ name, weekday }) =>
            `${name.length > 30 ? `${name.slice(0, 29)}…` : name} am ${DAY_NAMES[weekday - 1]}`,
        )
        .join(", ") + (items.length > 3 ? " und weitere" : "");
    const named = (wished: boolean) =>
      list(
        taken
          .filter((m) => m.wished === wished)
          .map((m) => ({
            name: nameWithoutDay(model.sessionNames.get(m.session_id)!),
            weekday: m.weekday,
          })),
      );
    const notes = [
      ...(named(true)
        ? [`Wie in deinem bisherigen Plan gelegt: ${named(true)}.`]
        : []),
      ...(named(false) ? [`Dafür mitverschoben: ${named(false)}.`] : []),
      ...(dropped.length
        ? [
            `Nicht übernommen, weil es nicht in die neue Woche passt: ${list(dropped)}. Du kannst die Einheit im neuen Plan selbst verschieben.`,
          ]
        : []),
    ];
    model.plan = withBuildRecord(
      model.plan,
      taken.length
        ? builtInAfter(builtIn, builtIn, findings(model), [
            { type: "set_session_weekday" },
          ])
        : builtIn,
      { taken: taken.length > 0, notes },
    );
    return notes;
  }

  /** Rows, check and audit of `createFromScaffold` (Handbuch 4.6). */
  private buildFromScaffold(
    input: CreateFromScaffoldInput,
    scaffold: PlannedScaffold,
    dataset: ArnoldDataset,
    actor: Actor,
    now: string,
    startLoads: DraftStartLoads | null,
  ): CommitPlan<PlanWriteResult> {
    const { built } = input;
    const warnings: string[] = [...(input.notes ?? [])];
    const ctx: EditContext = {
      dataset,
      now,
      id: () => this.newId(),
      ...this.loadsFor(dataset, now, startLoads, true),
    };
    // B-01: names as built, each once; no numbering.
    assertUniqueNames(built);
    // A-1: every unit of the scaffold plan has its weekday (the planner
    // places every unit; a gap is a broken scaffold, not a choice).
    const dayless = [...built.strength, ...built.runs, ...built.cardio].filter(
      (unit) => unit.preferred_weekday === null,
    );
    if (dayless.length) throw plannerFailed();

    // Strength sessions through the one builder of new plans.
    const strength = built.strength.map((s) => ({
      session_name: s.session_name,
      preferred_weekday: s.preferred_weekday,
      cardio_finisher_min: s.cardio_finisher_min,
      exercises: s.exercises.map(({ slot_id: _slot, ...e }) => e),
    }));
    if (!strength.length && !built.runs.length && !built.cardio.length)
      throw planError(
        "VALIDATION_ERROR",
        "Das Wochengerüst ergibt keine Einheit. Es wurde nichts gespeichert.",
      );
    // The plan's weekly goal is its training days (Kevin 09.12.2026): the
    // weekdays with strength or a run. The planner's `days_per_week` counts
    // only strength days in an `extra` week (`days_total`).
    const trainingDays = new Set(
      [...built.strength, ...built.runs].map((unit) => unit.preferred_weekday),
    ).size;
    const model = buildNewPlan(ctx, {
      name: input.name ?? "Trainingsplan",
      days_per_week:
        scaffold.profile.days_total !== undefined && trainingDays > 0
          ? trainingDays
          : scaffold.profile.days_per_week,
      sessions: strength,
      ...(input.plan_family_id === undefined
        ? {}
        : { plan_family_id: input.plan_family_id }),
      ...(input.explanation === undefined
        ? {}
        : { explanation: input.explanation }),
    });
    // Positions keep their place (slot_id): model order = built order.
    const sessionIds: Record<string, string> = {};
    model.sessionOrder.forEach((sessionId, index) => {
      const source = built.strength[index];
      if (!source) return;
      sessionIds[source.session_key] = sessionId;
      const ordered = [...source.exercises].sort(
        (a, b) => a.exercise_order - b.exercise_order,
      );
      (model.sessionItems.get(sessionId) ?? []).forEach((itemId, i) => {
        const state = model.items.get(itemId);
        const slot = ordered[i]?.slot_id;
        if (state && slot !== undefined)
          state.current = { ...state.current, slot_id: slot };
      });
    });

    // Runs with placement and race flag (016).
    const runIds: Record<string, string> = {};
    for (const run of built.runs) {
      const before = new Set(model.runOrder);
      applyEdit(
        model,
        {
          type: "add_run_session",
          session_name: run.session_name,
          run_type: run.run_type,
          preferred_weekday: run.preferred_weekday,
          template: { level: 0, minutes: run.minutes_range },
        },
        ctx,
      );
      const sessionId = model.runOrder.find((id) => !before.has(id));
      const state = sessionId ? model.runSessions.get(sessionId) : undefined;
      if (!sessionId || !state) throw plannerFailed();
      const host =
        run.placement === "after_strength" && run.after_session_key !== null
          ? sessionIds[run.after_session_key]
          : undefined;
      if (run.placement === "after_strength" && host === undefined)
        warnings.push(
          `${state.current.session_name} steht an einem eigenen Tag, weil die Krafteinheit davor keine Übung hat.`,
        );
      state.current = ArnoldPlanRunSessionSchema.parse({
        ...state.current,
        placement: host === undefined ? "own_day" : "after_strength",
        ...(host === undefined ? {} : { after_session_id: host }),
        is_race: run.is_race,
      });
      runIds[run.run_slot_id] = sessionId;
    }

    // Own cardio sessions (AB-60), rows of the model like runs.
    const cardioIds: Record<string, string> = {};
    built.cardio.forEach((c, i) => {
      const sessionId = this.newId();
      cardioIds[c.cardio_slot_id] = sessionId;
      const row = ArnoldPlanCardioSessionSchema.parse({
        plan_cardio_session_id: this.newId(),
        plan_version_id: model.plan.plan_version_id,
        session_id: sessionId,
        session_order: i + 1,
        session_name: c.session_name,
        ...(c.preferred_weekday === null
          ? {}
          : { preferred_weekday: c.preferred_weekday }),
        minutes: c.minutes,
        intensity: c.intensity,
        modality: c.modality,
        status: "active",
        row_revision: 1,
      });
      model.cardioSessions.set(sessionId, { original: null, current: row });
      model.cardioOrder.push(sessionId);
    });
    // Mobility routines with Arnold's exercises (direct build, 09.12.2026).
    // A warm-up block is no routine of its own; a place without exercises,
    // without a day and without its strength session is left out and named.
    const mobilityIds: Record<string, string> = {};
    for (const m of built.mobility) {
      if (m.kind === "warmup") continue;
      const host =
        m.kind === "after_strength" && m.after_session_key !== null
          ? sessionIds[m.after_session_key]
          : undefined;
      const ownDay = host === undefined;
      if (!m.exercise_ids.length || (ownDay && !m.weekdays.length)) {
        warnings.push(
          `${m.session_name} fehlt im Plan, weil Arnold dafür keinen passenden Platz in der Woche gefunden hat.`,
        );
        continue;
      }
      const before = new Set(model.mobilityOrder);
      applyEdit(
        model,
        {
          type: "add_mobility_session",
          kind: m.kind === "morning" ? "morning" : "session",
          session_name: m.session_name,
          minutes: m.minutes,
          exercise_ids: m.exercise_ids as never,
          ...(ownDay
            ? {
                placement: "own_day" as const,
                weekdays:
                  m.kind === "morning" ? m.weekdays : m.weekdays.slice(0, 1),
              }
            : {
                placement: "after_strength" as const,
                after_session_id: host,
              }),
        },
        ctx,
      );
      const sessionId = model.mobilityOrder.find((id) => !before.has(id));
      if (!sessionId) throw plannerFailed();
      mobilityIds[m.mobility_slot_id] = sessionId;
    }
    warnings.push(...pickWarnings(built));

    // Scaffold with its bindings; a binding that does not fit fails closed.
    let bound: PlannedScaffold;
    try {
      bound = bindSessions(scaffold, {
        strength: sessionIds,
        runs: runIds,
        cardio: cardioIds,
        mobility: mobilityIds,
      });
    } catch {
      throw plannerFailed();
    }

    // Exceptions with the user's wording; a session named by its scaffold
    // key is bound to the new session (the caller knows no ids yet).
    const sessionOf = (value: string | undefined) =>
      value === undefined
        ? undefined
        : (sessionIds[value] ?? runIds[value] ?? cardioIds[value] ?? value);
    // OR-63 A4: a place that is not in the new plan is refused, never a
    // silent `override_unused`.
    const strengthLike = new Set([
      ...Object.values(sessionIds),
      ...Object.values(runIds),
      ...Object.values(cardioIds),
    ]);
    // B-16 (OR-76): spacing findings name a hard cardio session in
    // `run_session_id` too.
    const runLike = new Set([
      ...Object.values(runIds),
      ...Object.values(cardioIds),
    ]);
    const overrides: Override[] = [];
    for (const raw of input.overrides) {
      const scope = {
        ...raw.scope,
        ...(raw.scope?.session_id !== undefined
          ? { session_id: sessionOf(raw.scope.session_id) }
          : {}),
        ...(raw.scope?.run_session_id !== undefined
          ? { run_session_id: sessionOf(raw.scope.run_session_id) }
          : {}),
      };
      const check = validateOverride(
        { ...raw, scope },
        overrides,
        scaffold.profile.path,
      );
      if (!check.ok) throw planError(check.error, check.fix_hint_de);
      if (scope.session_id !== undefined && !strengthLike.has(scope.session_id))
        throw planError(
          "OVERRIDE_NOT_ALLOWED",
          "Diese Einheit gibt es im Plan nicht. Nenne eine Einheit des Gerüsts.",
        );
      if (
        scope.run_session_id !== undefined &&
        !runLike.has(scope.run_session_id)
      )
        throw planError(
          "OVERRIDE_NOT_ALLOWED",
          "Diesen Lauf gibt es im Plan nicht. Nenne einen Lauf oder eine Cardio-Einheit des Gerüsts.",
        );
      overrides.push({
        code: raw.code,
        scope,
        user_wording: raw.user_wording.trim(),
        ...(raw.value === undefined ? {} : { value: raw.value }),
        drawback_de: drawbackOf(raw.code, scope),
        created_at: now,
        plan_version: model.plan.plan_version_id,
      });
    }
    model.plan = {
      ...model.plan,
      week_scaffold: bound,
      ...(overrides.length ? { overrides } : {}),
    };

    const changes = finalizeModel(model, now);
    warnings.push(
      ...this.keepDays(input, dataset, model, scaffold.profile, ctx, now),
    );
    changes.splice(0, changes.length, ...finalizeModel(model, now));
    // B-14 (OR-76): an exception with a quantity takes the number of its
    // finding when the caller names none; finalizeModel puts the version's
    // own row first.
    if (
      this.fillOverrideValues(dataset, model, {
        profile: scaffold.profile,
        spared: null,
      })
    )
      changes[0] = { table: "plans", before: null, after: model.plan };
    const candidate = this.candidateDataset(dataset, model);
    const projected = projectVersion(candidate, model.plan);
    const validation = this.checked(
      projected,
      candidate,
      undefined,
      this.rulesFor(
        candidate,
        model.plan,
        [...model.items.values()].map((state) => state.current),
        { profile: scaffold.profile, spared: null },
      ),
    );
    this.assertStorable(validation);
    if (input.origin === "ai_proposal")
      warnings.push(
        "Der Planvorschlag wurde als Entwurf gespeichert. Er wird erst nach ausdrücklicher Bestätigung aktiviert.",
      );
    const result: PlanWriteResult = {
      plan: {
        version: projected,
        based_on_plan_version_id: null,
        schema_limits: this.limitsFor(projected),
      },
      activation: null,
      validation,
      changes: [],
      warnings: input.dry_run
        ? [...warnings, "Trockenlauf: Es wurde nichts gespeichert."]
        : warnings,
      schema_limits: this.limitsFor(projected),
    };
    return {
      changes,
      result,
      audit: this.auditFor(
        "create_training_plan",
        { request_id: input.request_id },
        model,
        [],
        actor,
        now,
      ),
    };
  }

  /**
   * The start weights for a new plan or an edit of a draft: the setup's proposal and every
   * later draft of the same account, estimated from its stored answers; null
   * without a setup to estimate from. Read before the transaction; the
   * fingerprint stays over the input, so a repeated request replays its stored
   * result. A failing read of the setup fails the write (closed), it never
   * drops the estimate silently.
   */
  private async draftStartLoads(
    operation: PlanWriteOperation,
    context: unknown,
  ): Promise<DraftStartLoads | null> {
    if (
      (operation !== "update_plan_draft" &&
        operation !== "create_training_plan") ||
      !this.startLoads
    )
      return null;
    try {
      return await this.startLoads(context);
    } catch (error) {
      if (error instanceof PlanError) throw error;
      throw planError(
        "PERMISSION_DENIED",
        "Die Einrichtung zu diesem Entwurf ist nicht zugänglich.",
      );
    }
  }

  /**
   * Where a position without a weight takes one from: in a new plan the
   * active plan first (its weights stay, unless they were only estimated),
   * then the user's own recent history, and only then the estimate.
   */
  private loadsFor(
    dataset: ArnoldDataset,
    now: string,
    startLoads: DraftStartLoads | null,
    newPlan: boolean,
  ): Partial<EditContext> {
    const today = localDay(now, checkTimezone(dataset));
    const active = newPlan ? activePlan(dataset) : null;
    const planned = active
      ? dataset.planItems.filter(
          (i) =>
            i.plan_version_id === active.plan_version_id &&
            i.status === "active",
        )
      : [];
    const exercises = new Map(dataset.exercises.map((e) => [e.exercise_id, e]));
    const isEstimate = (item: ArnoldPlanItem) => {
      const exercise = exercises.get(item.exercise_id);
      return (
        !!exercise &&
        !item.load_confirmed &&
        startLoads?.estimate(item, exercise) === item.target_load_kg
      );
    };
    return {
      ...(planned.length
        ? {
            planLoad: (item: ArnoldPlanItem) =>
              startLoadFromPlan({
                positions: planned.filter(
                  (i) => i.exercise_id === item.exercise_id,
                ),
                position: item,
                isEstimate,
              }),
          }
        : {}),
      ownLoad: (item: ArnoldPlanItem) =>
        startLoadFromHistory({
          sessions: pastSessions(
            dataset,
            item.exercise_id,
            // Nothing older counts, so nothing older is searched.
            { from: addDays(today, -HISTORY_LOAD_MAX_AGE_DAYS) },
            Number.MAX_SAFE_INTEGER,
          ),
          position: item,
          today,
        }),
      ...(startLoads ? { startLoad: startLoads.estimate } : {}),
      ...(startLoads?.reps ? { cappedReps: startLoads.reps } : {}),
    };
  }

  /**
   * Builds the row changes, the result and the audit trail for one operation.
   *
   * Runs inside the tracker lock with the dataset as just read, so every check
   * here is made against the state the write will actually be applied to.
   */
  private build(
    operation: PlanWriteOperation,
    input: Record<string, unknown>,
    dataset: ArnoldDataset,
    actor: Actor,
    now: string,
    startLoads: DraftStartLoads | null = null,
    answers: CheckAnswers = { profile: null, spared: null },
    /** With the temporary versions, for the adjustments an activation moves. */
    stored: ArnoldDataset = dataset,
  ): CommitPlan<PlanWriteResult> {
    const warnings: string[] = [];
    // B11: the user's own exercises are created in the same write as the plan.
    let ownExercises: OwnExercises = { changes: [], audit: [] };
    if (operation === "create_training_plan") {
      ownExercises = this.ownExercises(input, dataset, actor, now);
      if (ownExercises.dataset) dataset = ownExercises.dataset;
      if (ownExercises.input) input = ownExercises.input;
      if (ownExercises.changes.length)
        warnings.push(
          `${ownExercises.changes.length} eigene Übung(en) angelegt. Fehlen Muskeln (primary_muscles) oder Art (kind), zählt Arnold ihre Sätze nicht zum Wochenvolumen.`,
        );
    }
    // The mat answer (D-07): the stored mobility profile first; before it
    // exists, the open setup's answer (RDS-017); otherwise unknown. Only true
    // lets floor exercises into the morning; nothing here writes the answer.
    const ctx: EditContext = {
      dataset,
      now,
      id: () => this.newId(),
      ...(operation === "update_plan_draft" ||
      operation === "create_training_plan"
        ? this.loadsFor(
            dataset,
            now,
            startLoads,
            operation === "create_training_plan",
          )
        : {}),
    };

    if (
      operation === "activate_training_plan" ||
      operation === "archive_plan_draft"
    )
      return this.buildLifecycle(
        operation,
        input,
        dataset,
        actor,
        now,
        answers,
        stored,
      );

    let model: DraftModel;
    let basedOn: string | null = null;
    let changeSource: TrainingPlanVersion | null = null;
    // What the build itself broke stays hard until it is fixed; worked out
    // once the edited plan is final.
    let builtIn: (() => readonly string[]) | null = null;

    if (operation === "create_training_plan") {
      const parsed = PlanWriteInputs.create_training_plan.parse(input);
      model = buildNewPlan(ctx, parsed);
      // W4-04 (route v2, Handbuch 4.14): without a scaffold reference only
      // an imported plan becomes an analysis plan (analysis scaffold, F108);
      // any other plan without picks is built as before (no scaffold).
      if (parsed.origin === "imported")
        model.plan = {
          ...model.plan,
          week_scaffold: analysisScaffold("imported", new Date(now)),
        };
      if (parsed.origin === "ai_proposal")
        warnings.push(
          "Der Planvorschlag wurde als Entwurf gespeichert. Er wird erst nach ausdrücklicher Bestätigung aktiviert.",
        );
    } else if (operation === "create_plan_version") {
      const parsed = PlanWriteInputs.create_plan_version.parse(input);
      const source = findPlan(dataset, parsed.source_plan_version_id);
      if (!source)
        throw planError(
          "PLAN_VERSION_NOT_FOUND",
          "Die Quell-Planversion existiert nicht.",
        );
      if (parsed.as_new_family)
        this.assertNothingBuiltIn(dataset, source, answers);
      model = deriveDraft(ctx, source, {
        asNewFamily: parsed.as_new_family,
        name: parsed.name,
      });
      basedOn = source.plan_version_id;
      changeSource = projectVersion(dataset, source);
      builtIn = () => this.builtInOf(dataset, source, answers);
      if (!model.sessionOrder.length && !model.runOrder.length)
        throw planError(
          "VALIDATION_ERROR",
          "Die Quell-Planversion enthält keine aktive Übung und kann nicht als Grundlage dienen.",
        );
    } else {
      const parsed = PlanWriteInputs.update_plan_draft.parse(input);
      const plan = findPlan(dataset, parsed.plan_version_id);
      if (!plan)
        throw planError(
          "PLAN_VERSION_NOT_FOUND",
          "Diese Planversion existiert nicht.",
        );
      if (plan.status !== "draft")
        throw planError(
          "PLAN_NOT_EDITABLE",
          `Eine Planversion mit dem Status "${plan.status}" wird nicht verändert. Erstelle mit create_plan_version eine neue Draft-Version.`,
        );
      this.assertRevision(plan, parsed.expected_row_revision);
      changeSource = projectVersion(dataset, plan);
      model = loadModel(dataset, plan);
      const weekdaysBefore = unitWeekdays(model);
      for (const edit of parsed.edits) applyEdit(model, edit, ctx);
      // Route v2, after the whole batch: a run after strength keeps a
      // strength session to follow (B-10), with a planned scaffold a new
      // session takes over the place of a gone one (A-5), and every unit the
      // batch added or moved has a weekday (A-1).
      settleRunAnchors(model, weekdaysBefore);
      rebindSessions(model);
      assertWeekdays(model, weekdaysBefore);
      followWeekdayNames(model, weekdaysBefore);
      basedOn = null;
      builtIn = () =>
        builtInAfter(
          this.builtInOf(dataset, plan, answers),
          this.hardFindings(dataset, plan, answers),
          this.hardFindings(
            this.candidateDataset(dataset, model),
            model.plan,
            answers,
          ),
          parsed.edits,
        );
    }

    // Duplicate version numbers inside a family are rejected before any write,
    // on top of the dataset-level uniqueness check.
    if (
      !model.planOriginal &&
      dataset.plans.some(
        (plan) =>
          plan.plan_family_id === model.plan.plan_family_id &&
          plan.version_no === model.plan.version_no,
      )
    )
      throw planError(
        "VERSION_NUMBER_CONFLICT",
        "Diese Versionsnummer ist in der Planfamilie bereits vergeben. Den Vorgang mit aktuellen Daten wiederholen.",
      );

    const changes = finalizeModel(model, now);
    if (builtIn && model.plan.week_scaffold?.kind === "planned") {
      model.plan = withBuildRecord(model.plan, builtIn());
      // finalizeModel puts the version's own row first.
      changes[0] = {
        table: "plans",
        before: model.planOriginal,
        after: model.plan,
      };
    }
    // An exception set in this batch is kept only where an open finding
    // takes it (Handbuch 4.14): otherwise it is not stored, with the hint
    // `override_unused`. Code only in the hint, never the user's words.
    // An exception with a quantity first takes the number of its finding as
    // `value`, or keeps a smaller one (B-14, OR-78), so the check below sees
    // what will be stored.
    const filled = this.fillOverrideValues(dataset, model, answers);
    const unusedCodes = this.dropUnusedOverrides(dataset, model, answers);
    // finalizeModel puts the version's own row first.
    if (unusedCodes.length || filled)
      changes[0] = {
        table: "plans",
        before: model.planOriginal,
        after: model.plan,
      };
    for (const code of unusedCodes) {
      warnings.push(
        `override_unused: Die Ausnahme für ${code} wurde nicht gespeichert, weil es an dieser Stelle keinen offenen Befund mit diesem Code gibt. Code und Stelle aus findings von validate_training_plan übernehmen.`,
      );
    }
    const projected = this.projectModel(dataset, model);
    const validation = this.checked(
      projected,
      dataset,
      undefined,
      this.rulesFor(
        dataset,
        model.plan,
        [...model.items.values()].map((state) => state.current),
        answers,
      ),
    );
    // A draft may be saved while incomplete, with findings of the plan check
    // too (route v2: only activation blocks) — but a structurally impossible
    // draft is refused outright.
    this.assertStorable(validation);

    const planChanges = changeSource
      ? diffVersions(changeSource, projected)
      : [];
    const result: PlanWriteResult = {
      plan: {
        version: projected,
        based_on_plan_version_id: basedOn,
        schema_limits: this.limitsFor(projected),
      },
      activation: null,
      validation,
      changes: planChanges,
      warnings,
      schema_limits: this.limitsFor(projected),
    };
    return {
      changes: [...ownExercises.changes, ...changes],
      result,
      audit: [
        ...ownExercises.audit,
        ...this.auditFor(operation, input, model, planChanges, actor, now),
      ],
    };
  }

  /**
   * B-14 (W3-09a2, OR-76, OR-78): an exception this batch set for a code
   * with a quantity (`QUANTITY_CODES`) covers today's deviation at most.
   * Without `value` it takes the number of its finding (same code and
   * scope); a stated `value` beyond that number (1e9 would cover
   * everything) is cut back to it, one that covers less stays. Without such
   * a finding nothing changes (the exception stays unused or is refused as
   * before). Returns whether the model changed. Route v2 only (rulesFor is
   * null otherwise).
   */
  private fillOverrideValues(
    dataset: ArnoldDataset,
    model: DraftModel,
    answers: CheckAnswers,
  ): boolean {
    const keyOf = (o: Override) => `${o.code}|${scopeKey(o.scope)}`;
    const kept = new Set((model.planOriginal?.overrides ?? []).map(keyOf));
    const overrides = model.plan.overrides ?? [];
    const pending = overrides.filter(
      (o) => QUANTITY_CODES[o.code] !== undefined && !kept.has(keyOf(o)),
    );
    if (!pending.length) return false;
    const rules = this.rulesFor(
      dataset,
      model.plan,
      [...model.items.values()].map((state) => state.current),
      answers,
    );
    if (rules === null) return false;
    const findings = this.evaluate(
      this.projectModel(dataset, model),
      dataset,
      rules,
    ).findings;
    let changed = false;
    const next = overrides.map((o) => {
      if (!pending.includes(o)) return o;
      const finding = findings.find(
        (f) =>
          f.code === o.code &&
          f.class === "overridable" &&
          f.status !== "overridden" &&
          scopeKey(f.scope) === scopeKey(o.scope),
      );
      const actual = finding === undefined ? null : overrideValueOf(finding);
      if (finding === undefined || actual === null) return o;
      const value =
        o.value === undefined ? actual : atMostToday(finding, actual, o.value);
      if (value === o.value) return o;
      changed = true;
      return { ...o, value };
    });
    if (changed)
      model.plan = ArnoldPlanVersionSchema.parse({
        ...model.plan,
        overrides: next,
      });
    return changed;
  }

  /**
   * Takes the exceptions this batch set but no open finding covers off the
   * finalized model (route v2, Handbuch 4.14) and returns their codes.
   * Exceptions the draft already had stay, also without effect: they show as
   * the hint `override_unused` (Handbuch 4.6). Runs after `finalizeModel`, so
   * the check sees weekdays and order exactly as they will be stored.
   */
  private dropUnusedOverrides(
    dataset: ArnoldDataset,
    model: DraftModel,
    answers: CheckAnswers,
  ): string[] {
    const keyOf = (o: Override) => `${o.code}|${scopeKey(o.scope)}`;
    const kept = new Set((model.planOriginal?.overrides ?? []).map(keyOf));
    const overrides = model.plan.overrides ?? [];
    if (!overrides.some((o) => !kept.has(keyOf(o)))) return [];
    const rules = this.rulesFor(
      dataset,
      model.plan,
      [...model.items.values()].map((state) => state.current),
      answers,
    );
    if (rules === null) return [];
    const unused = new Set(
      this.evaluate(this.projectModel(dataset, model), dataset, rules)
        .unused_overrides,
    );
    const dropped = overrides.filter(
      (o, i) => unused.has(i) && !kept.has(keyOf(o)),
    );
    if (!dropped.length) return [];
    const rest = overrides.filter((o) => !dropped.includes(o));
    const { overrides: _all, ...plan } = model.plan;
    model.plan = ArnoldPlanVersionSchema.parse(
      rest.length ? { ...plan, overrides: rest } : plan,
    );
    return dropped.map((o) => o.code);
  }

  /**
   * Refuses a structurally impossible draft. The list is fixed (11 codes, A1
   * K2); findings of the plan check never block saving a draft.
   */
  private assertStorable(validation: PlanValidationResult) {
    const blocking = validation.errors.filter(
      (issue) =>
        issue.code === "UNKNOWN_EXERCISE" ||
        issue.code === "DUPLICATE_PLAN_ITEM_ID" ||
        issue.code === "DUPLICATE_SESSION_ORDER" ||
        issue.code === "DUPLICATE_EXERCISE_ORDER" ||
        issue.code === "INCONSISTENT_SESSION" ||
        issue.code === "INVALID_REP_RANGE" ||
        issue.code === "INVALID_SET_COUNT" ||
        issue.code === "INVALID_TARGET_LOAD" ||
        issue.code === "INVALID_EXECUTION" ||
        issue.code === "INVALID_REST" ||
        issue.code === "LOAD_BASIS_MISMATCH",
    );
    if (blocking.length)
      throw planError(
        "VALIDATION_ERROR",
        blocking[0].message,
        blocking.map((issue) => `${issue.code}: ${issue.message}`),
      );
  }

  /**
   * Resolves `custom:` keys in a new plan to exercise ids.
   *
   * An exercise with the same name (German or English, ignoring case and
   * accents) or the same family key is reused; otherwise a new active
   * exercise is created with conservative defaults. Only referenced keys are
   * created, and a referenced key without a description is refused.
   */
  private ownExercises(
    input: Record<string, unknown>,
    dataset: ArnoldDataset,
    actor: Actor,
    now: string,
  ): OwnExercises {
    const parsed = PlanWriteInputs.create_training_plan.parse(input);
    const declared = parsed.custom_exercises ?? [];
    const referenced = new Set(
      parsed.sessions.flatMap((session) =>
        session.exercises
          .map((exercise) => exercise.exercise_id)
          .filter((id) => id.startsWith("custom:")),
      ),
    );
    if (!declared.length && !referenced.size) return { changes: [], audit: [] };
    const byKey = new Map<string, (typeof declared)[number]>();
    for (const exercise of declared) {
      if (byKey.has(exercise.key))
        throw planError(
          "VALIDATION_ERROR",
          `Der Schlüssel ${exercise.key} ist in custom_exercises doppelt vergeben.`,
        );
      byKey.set(exercise.key, exercise);
    }
    const missing = [...referenced].filter((key) => !byKey.has(key));
    if (missing.length)
      throw planError(
        "EXERCISE_NOT_FOUND",
        "Eine eigene Übung wird in einer Einheit verwendet, ist aber nicht in custom_exercises beschrieben.",
        missing,
      );

    const fold = (value: string) =>
      value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    const slug = (value: string) => fold(value).replace(/ /g, "-") || "eigene";
    const exercises = [...dataset.exercises];
    const mapping = new Map<string, string>();
    const changes: EntityChange[] = [];
    const audit: AuditEvent[] = [];
    for (const key of referenced) {
      const own = byKey.get(key)!;
      const name = fold(own.name_de);
      const family = slug(own.name_de);
      const existing = exercises.find(
        (exercise) =>
          exercise.status === "active" &&
          ([exercise.name_de, exercise.name_en].some(
            (label) => label !== null && fold(label) === name,
          ) ||
            exercise.family_key === family),
      );
      if (existing) {
        mapping.set(key, existing.exercise_id);
        continue;
      }
      const mode = own.default_execution_mode ?? "bilateral_simultaneous";
      const count = own.default_implement_count ?? 1;
      if (
        (mode === "unilateral" && count !== 1) ||
        (mode === "alternating" && count > 2)
      )
        throw planError(
          "VALIDATION_ERROR",
          `Die Angaben zur eigenen Übung „${own.name_de}“ widersprechen sich (Ausführung und Geräteanzahl).`,
        );
      const row = ArnoldExerciseSchema.parse({
        exercise_id: this.newId(),
        name_de: own.name_de,
        name_en: null,
        family_key: family,
        variant_key: "eigene",
        equipment: own.equipment ?? "nicht angegeben",
        // Stated muscles also give the muscle group the weekly sets count
        // for; without any, the group stays unknown, never guessed.
        primary_muscle:
          own.primary_muscle ??
          (own.primary_muscles
            ? MUSCLE_GROUP_LABEL[MUSCLE_GROUP_OF[own.primary_muscles[0]]]
            : "nicht angegeben"),
        ...(own.kind ? { kind: own.kind } : {}),
        ...(own.mechanic ? { mechanic: own.mechanic } : {}),
        ...(own.primary_muscles
          ? { primary_muscles: own.primary_muscles }
          : {}),
        ...(own.secondary_muscles
          ? {
              secondary_muscles: own.secondary_muscles.filter(
                (muscle) => !own.primary_muscles?.includes(muscle),
              ),
            }
          : {}),
        default_load_basis: own.default_load_basis ?? "total",
        default_execution_mode: mode,
        default_implement_count: count,
        status: "active",
        created_at_utc: now,
        updated_at_utc: now,
        row_revision: 1,
      });
      exercises.push(row);
      mapping.set(key, row.exercise_id);
      changes.push({ table: "exercises", before: null, after: row });
      audit.push(
        this.event(
          "EXERCISE_CREATED",
          row.exercise_id,
          String(input.request_id),
          actor,
          now,
          {
            previous: null,
            next: 1,
            fields: { name_de: { before: null, after: row.name_de } },
          },
        ),
      );
    }
    return {
      changes,
      audit,
      dataset: changes.length ? { ...dataset, exercises } : undefined,
      input: {
        ...input,
        sessions: parsed.sessions.map((session) => ({
          ...session,
          exercises: session.exercises.map((exercise) => ({
            ...exercise,
            exercise_id:
              mapping.get(exercise.exercise_id) ?? exercise.exercise_id,
          })),
        })),
      },
    };
  }

  /** Activation and discarding: the two lifecycle transitions. */
  private buildLifecycle(
    operation: "activate_training_plan" | "archive_plan_draft",
    input: Record<string, unknown>,
    dataset: ArnoldDataset,
    actor: Actor,
    now: string,
    answers: CheckAnswers = { profile: null, spared: null },
    stored: ArnoldDataset = dataset,
  ): CommitPlan<PlanWriteResult> {
    const parsed =
      operation === "activate_training_plan"
        ? PlanWriteInputs.activate_training_plan.parse(input)
        : PlanWriteInputs.archive_plan_draft.parse(input);
    const plan = findPlan(dataset, parsed.plan_version_id);
    if (!plan)
      throw planError(
        "PLAN_VERSION_NOT_FOUND",
        "Diese Planversion existiert nicht.",
      );
    // Taken over in the card a moment ago, and the chat confirms the revision
    // it still knows: activating is the one step since, so exactly that one
    // applies. After any other change the refusals below stand.
    if (
      operation === "activate_training_plan" &&
      plan.status === "active" &&
      plan.row_revision === parsed.expected_row_revision + 1 &&
      "confirmation" in parsed &&
      parsed.confirmation.plan_version_id === plan.plan_version_id &&
      parsed.confirmation.row_revision === parsed.expected_row_revision
    )
      throw planError(
        "INVALID_STATUS_TRANSITION",
        "Dieser Plan gilt schon. Es ist nichts mehr zu tun.",
      );
    const target =
      operation === "activate_training_plan" ? "active" : "archived";
    if (
      (operation === "archive_plan_draft" && plan.status !== "draft") ||
      !canTransition(plan.status, target)
    )
      throw planError(
        "INVALID_STATUS_TRANSITION",
        `Der Übergang von "${plan.status}" nach "${target}" ist nicht zulässig.`,
      );
    this.assertRevision(plan, parsed.expected_row_revision);

    const changes: EntityChange[] = [];
    const audit: AuditEvent[] = [];
    const projected = projectVersion(dataset, plan);

    if (operation === "archive_plan_draft") {
      // A never-activated draft cannot be stored as `archived` without an
      // activation timestamp, so a zero-length window records the discard
      // without ever counting as a plan that was in force. See the schema
      // limits section of the contract document.
      const after = {
        ...plan,
        status: "archived" as const,
        activated_at_utc: now,
        retired_at_utc: now,
        updated_at_utc: now,
        row_revision: plan.row_revision + 1,
      };
      changes.push({ table: "plans", before: plan, after });
      audit.push(
        this.event(
          "PLAN_DRAFT_ARCHIVED",
          plan.plan_version_id,
          parsed.request_id,
          actor,
          now,
          {
            previous: plan.row_revision,
            next: after.row_revision,
            fields: { status: { before: "draft", after: "archived" } },
            reason: "reason" in parsed && parsed.reason ? parsed.reason : null,
          },
        ),
      );
      return {
        changes,
        result: {
          plan: {
            version: { ...projected, status: "archived", editable: false },
            based_on_plan_version_id: null,
            schema_limits: this.limitsFor(projected),
          },
          activation: null,
          validation: null,
          changes: [],
          warnings: [
            "Der Entwurf wurde verworfen. Da PLANS keinen eigenen Verwurfs-Status kennt, ist er als archivierte Version mit identischem Aktivierungs- und Archivierungszeitpunkt hinterlegt und gilt damit nie als aktiv gewesen.",
          ],
          schema_limits: this.limitsFor(projected),
        },
        audit,
      };
    }

    // Re-read from the activation schema: the archive branch above has already
    // returned, so only an activation payload can reach this point.
    const { confirmation } =
      PlanWriteInputs.activate_training_plan.parse(input);
    if (
      confirmation.plan_version_id !== plan.plan_version_id ||
      confirmation.row_revision !== plan.row_revision
    )
      throw planError(
        "STALE_CONFIRMATION",
        "Die Bestätigung gehört zu einer anderen Planversion oder zu einem älteren Stand. Den Plan erneut prüfen und bestätigen.",
        [
          `confirmed_plan_version_id=${confirmation.plan_version_id}`,
          `confirmed_row_revision=${confirmation.row_revision}`,
          `current_row_revision=${plan.row_revision}`,
        ],
      );
    // Discarding needs no check; activation blocks on the findings too
    // (route v2: PLAN_INVALID while a hard or open overridable one is left).
    const validation = this.checked(
      projected,
      dataset,
      undefined,
      this.rulesFor(dataset, plan, dataset.planItems, answers),
    );
    if (!validation.valid) {
      const reasons = blockingReasons(projected, validation);
      throw planError(
        "PLAN_INVALID",
        refusalText("Der Plan lässt sich so nicht übernehmen.", reasons),
        reasons.map(({ code, text }) =>
          isPlanRuleCode(code)
            ? `PLAN_RULE_VIOLATION: ${code}: ${text}`
            : `${code}: ${text}`,
        ),
      );
    }

    // The previously active version is archived in the same batch, so there is
    // no instant in which two versions are active, and none in which none is.
    const previous = activePlan(dataset);
    let archivedAt: string | null = null;
    if (previous && previous.plan_version_id !== plan.plan_version_id) {
      const retired = {
        ...previous,
        status: "archived" as const,
        retired_at_utc: now,
        updated_at_utc: now,
        row_revision: previous.row_revision + 1,
      };
      changes.push({ table: "plans", before: previous, after: retired });
      archivedAt = now;
      audit.push(
        this.event(
          "PLAN_ARCHIVED",
          previous.plan_version_id,
          parsed.request_id,
          actor,
          now,
          {
            previous: previous.row_revision,
            next: retired.row_revision,
            fields: {
              status: { before: previous.status, after: "archived" },
              retired_at_utc: { before: previous.retired_at_utc, after: now },
            },
          },
        ),
      );
    }
    const activated = {
      ...plan,
      status: "active" as const,
      activated_at_utc: now,
      updated_at_utc: now,
      row_revision: plan.row_revision + 1,
    };
    changes.push({ table: "plans", before: plan, after: activated });
    audit.push(
      this.event(
        "PLAN_ACTIVATED",
        plan.plan_version_id,
        parsed.request_id,
        actor,
        now,
        {
          previous: plan.row_revision,
          next: activated.row_revision,
          fields: {
            status: { before: "draft", after: "active" },
            activated_at_utc: { before: null, after: now },
          },
        },
      ),
    );
    audit.push(
      this.event(
        "PLAN_VALIDATED",
        plan.plan_version_id,
        parsed.request_id,
        actor,
        now,
        {
          previous: plan.row_revision,
          next: activated.row_revision,
          fields: {
            confirmed_row_revision: {
              before: null,
              after: confirmation.row_revision,
            },
          },
        },
      ),
    );

    // A confirmed adjustment for a while follows the new plan in the same
    // write; one that cannot is named in the answer.
    const carried = carryAdjustments(
      stored,
      plan,
      now,
      () => this.newId(),
      answers.spared,
    );
    for (const { before, after, effect, changes: rows } of carried) {
      changes.push(...rows);
      if (effect.outcome === "unchanged") continue;
      const event = (
        type: AuditEvent["event_type"],
        a: ArnoldPlanAdjustment,
        previous: number | null,
        next: number,
        fields: Record<string, { before: unknown; after: unknown }>,
      ) =>
        this.event(type, a.plan_adjustment_id, parsed.request_id, actor, now, {
          previous,
          next,
          fields,
        });
      audit.push(
        event(
          "PLAN_ADJUSTMENT_CANCELLED",
          before,
          before.row_revision,
          before.row_revision + 1,
          { status: { before: before.status, after: "cancelled" } },
        ),
      );
      if (after)
        audit.push(
          event("PLAN_ADJUSTMENT_CREATED", after, null, 1, {
            status: { before: null, after: after.status },
            base_plan_version_id: {
              before: before.base_plan_version_id,
              after: after.base_plan_version_id,
            },
          }),
        );
    }

    return {
      changes,
      result: {
        plan: {
          version: {
            ...projected,
            status: "active",
            activated_at_utc: now,
            updated_at_utc: now,
            row_revision: activated.row_revision,
            editable: false,
          },
          based_on_plan_version_id: null,
          schema_limits: this.limitsFor(projected),
        },
        activation: {
          plan_version_id: plan.plan_version_id,
          plan_family_id: plan.plan_family_id,
          version_no: plan.version_no,
          activated_at_utc: now,
          row_revision: activated.row_revision,
          archived_plan_version_id:
            previous && previous.plan_version_id !== plan.plan_version_id
              ? previous.plan_version_id
              : null,
          archived_at_utc: archivedAt,
          verified: true,
          ...(carried.length
            ? { adjustments: carried.map((c) => c.effect) }
            : {}),
        },
        validation: { ...validation, status: "active", activatable: false },
        changes: [],
        warnings: [],
        schema_limits: this.limitsFor(projected),
      },
      audit,
    };
  }

  private assertRevision(plan: ArnoldPlanVersion, expected: number) {
    if (plan.row_revision !== expected)
      throw planError(
        "REVISION_CONFLICT",
        "Dieser Plan wurde zwischenzeitlich verändert. Erneut laden und die Änderung noch einmal prüfen.",
        [`current_row_revision=${plan.row_revision}`],
      );
  }

  /** Projects the finished model without writing it, for validation and output. */
  private projectModel(
    dataset: ArnoldDataset,
    model: DraftModel,
  ): TrainingPlanVersion {
    return projectVersion(this.candidateDataset(dataset, model), model.plan);
  }

  /** The dataset as it will be once the model is written. */
  private candidateDataset(
    dataset: ArnoldDataset,
    model: DraftModel,
  ): ArnoldDataset {
    const candidate: ArnoldDataset = {
      ...dataset,
      plans: [
        ...dataset.plans.filter(
          (plan) => plan.plan_version_id !== model.plan.plan_version_id,
        ),
        model.plan,
      ],
      planItems: [
        ...dataset.planItems.filter(
          (item) => item.plan_version_id !== model.plan.plan_version_id,
        ),
        ...[...model.items.values()].map((state) => state.current),
      ],
      planRunSessions: [
        ...dataset.planRunSessions.filter(
          (row) => row.plan_version_id !== model.plan.plan_version_id,
        ),
        ...[...model.runSessions.values()].map((state) => state.current),
      ],
      planMobilitySessions: [
        ...(dataset.planMobilitySessions ?? []).filter(
          (row) => row.plan_version_id !== model.plan.plan_version_id,
        ),
        ...[...model.mobilitySessions.values()].map((state) => state.current),
      ],
      // Own cardio sessions (AB-60); a dataset without the table stays so
      // while the model brings none.
      ...(dataset.planCardioSessions || model.cardioSessions.size
        ? {
            planCardioSessions: [
              ...(dataset.planCardioSessions ?? []).filter(
                (row) => row.plan_version_id !== model.plan.plan_version_id,
              ),
              ...[...model.cardioSessions.values()].map(
                (state) => state.current,
              ),
            ],
          }
        : {}),
    };
    return candidate;
  }

  private event(
    event_type: AuditEvent["event_type"],
    entity_id: string,
    operation_id: string,
    actor: Actor,
    at: string,
    detail: {
      previous: number | null;
      next: number;
      fields: Record<string, { before: unknown; after: unknown }>;
      reason?: string | null;
    },
  ): AuditEvent {
    return {
      operation_id,
      event_type,
      entity_id,
      at,
      actor: actor.subject,
      previous_revision: detail.previous,
      new_revision: detail.next,
      result: "verified",
      changed_fields: Object.keys(detail.fields),
      correction_reason: detail.reason ?? null,
      changes: detail.fields,
    };
  }

  /**
   * The audit trail for a content operation.
   *
   * One top-level event for the version plus one per affected session and
   * position. Events are merged per (type, entity) because the audit log
   * deduplicates on that key, so two changes to the same session must arrive as
   * one event with both fields rather than one overwriting the other.
   */
  private auditFor(
    operation: PlanWriteOperation,
    input: Record<string, unknown>,
    model: DraftModel,
    changes: readonly PlanChange[],
    actor: Actor,
    now: string,
  ): AuditEvent[] {
    const operationId = String(input.request_id);
    const previous = model.planOriginal?.row_revision ?? null;
    const next = model.plan.row_revision;
    const fields: Record<string, { before: unknown; after: unknown }> = {};
    // Mobility sessions have their own events (no free text); the generic
    // session events below would carry names and the full routine.
    // Own cardio sessions likewise (W3-07c): values only, never a name.
    const mobilityIds = new Set([
      ...model.mobilitySessions.keys(),
      ...model.cardioSessions.keys(),
    ]);
    const isMobility = (change: PlanChange) =>
      change.session_id !== null && mobilityIds.has(change.session_id);
    // Exceptions have their own events too (I-11: code and place, never the
    // user's words). They come from the model, so a plan created with
    // exceptions records them as well; a derived version is one logical copy
    // and stays covered by PLAN_DRAFT_CREATED alone.
    const isOverride = (change: PlanChange) =>
      change.kind === "override_recorded" || change.kind === "override_removed";
    const overrideChanges =
      operation === "create_plan_version"
        ? []
        : diffOverrides(model.planOriginal?.overrides, model.plan.overrides);
    changes = changes.filter(
      (change) => !isMobility(change) && !isOverride(change),
    );
    for (const change of changes)
      if (!CHANGE_EVENT[change.kind]) {
        // Changes without an entity-level event type (retargeting, reordering)
        // are recorded on the version itself, keyed so they stay traceable.
        const key = [
          change.plan_item_id ?? change.session_id ?? "plan",
          change.field ?? change.kind,
        ]
          .filter(Boolean)
          .join(".");
        fields[key] = { before: change.before, after: change.after };
      }
    if (!Object.keys(fields).length)
      fields.row_revision = { before: previous, after: next };

    const events = new Map<string, AuditEvent>();
    events.set(
      `${TOP_EVENT[operation]}:${model.plan.plan_version_id}`,
      this.event(
        TOP_EVENT[operation],
        model.plan.plan_version_id,
        operationId,
        actor,
        now,
        { previous, next, fields },
      ),
    );
    if (operation === "create_training_plan") {
      events.set(
        `PLAN_DRAFT_CREATED:${model.plan.plan_version_id}`,
        this.event(
          "PLAN_DRAFT_CREATED",
          model.plan.plan_version_id,
          operationId,
          actor,
          now,
          {
            previous,
            next,
            fields: { status: { before: null, after: "draft" } },
          },
        ),
      );
      // Creating a plan from scratch genuinely adds every session and position,
      // and there is no earlier version to diff against, so the entity events
      // come from the model itself. A version *derived* from another is one
      // logical copy and is covered by PLAN_DRAFT_CREATED alone.
      for (const sessionId of model.sessionOrder)
        events.set(
          `SESSION_ADDED:${sessionId}`,
          this.event("SESSION_ADDED", sessionId, operationId, actor, now, {
            previous,
            next,
            fields: {
              session_name: {
                before: null,
                after: model.sessionNames.get(sessionId),
              },
            },
          }),
        );
      for (const state of model.items.values())
        events.set(
          `PLAN_EXERCISE_ADDED:${state.current.plan_item_id}`,
          this.event(
            "PLAN_EXERCISE_ADDED",
            state.current.plan_item_id,
            operationId,
            actor,
            now,
            {
              previous,
              next,
              fields: {
                exercise_id: { before: null, after: state.current.exercise_id },
              },
            },
          ),
        );
    }

    for (const change of changes) {
      const mapped = CHANGE_EVENT[change.kind];
      if (!mapped) continue;
      const entity =
        mapped.entity === "session" ? change.session_id : change.plan_item_id;
      if (!entity) continue;
      const key = `${mapped.event}:${entity}`;
      const existing = events.get(key);
      const changed = {
        [change.field ?? change.kind]: {
          before: change.before,
          after: change.after,
        },
      };
      events.set(
        key,
        existing
          ? {
              ...existing,
              changed_fields: [
                ...new Set([
                  ...existing.changed_fields,
                  ...Object.keys(changed),
                ]),
              ],
              changes: { ...existing.changes, ...changed },
            }
          : this.event(mapped.event, entity, operationId, actor, now, {
              previous,
              next,
              fields: changed,
            }),
      );
    }
    for (const change of overrideChanges) {
      const type =
        change.kind === "override_recorded"
          ? "PLAN_OVERRIDE_RECORDED"
          : "PLAN_OVERRIDE_REMOVED";
      const key = `${type}:${model.plan.plan_version_id}`;
      const field = `${change.field}@${change.after ?? change.before}`;
      const fieldChange = {
        [field]: { before: change.before, after: change.after },
      };
      const existing = events.get(key);
      events.set(
        key,
        existing
          ? {
              ...existing,
              changed_fields: [...existing.changed_fields, field],
              changes: { ...existing.changes, ...fieldChange },
            }
          : this.event(
              type,
              model.plan.plan_version_id,
              operationId,
              actor,
              now,
              { previous, next, fields: fieldChange },
            ),
      );
    }
    if (operation !== "create_plan_version")
      for (const event of this.mobilityEvents(
        model,
        operationId,
        actor,
        now,
        previous,
        next,
      ))
        events.set(`${event.event_type}:${event.entity_id}`, event);
    if (operation !== "create_plan_version")
      for (const event of this.cardioEvents(
        model,
        operationId,
        actor,
        now,
        previous,
        next,
      ))
        events.set(`${event.event_type}:${event.entity_id}`, event);
    return [...events.values()];
  }

  /**
   * One event per own cardio session this operation created, changed or
   * removed (W3-07c). Minutes, intensity, kind, weekday and status only:
   * never the name or any free text.
   */
  private cardioEvents(
    model: DraftModel,
    operationId: string,
    actor: Actor,
    now: string,
    previous: number | null,
    next: number,
  ): AuditEvent[] {
    const events: AuditEvent[] = [];
    for (const state of [...model.cardioSessions.values()].sort((a, b) =>
      a.current.session_id < b.current.session_id ? -1 : 1,
    )) {
      const { original, current } = state;
      if (original === current) continue;
      const sessionId = current.session_id;
      const detail = (
        fields: Record<string, { before: unknown; after: unknown }>,
      ) => ({ previous, next, fields });
      if (!original) {
        if (current.status !== "active") continue;
        events.push(
          this.event(
            "PLAN_CARDIO_SESSION_CREATED",
            sessionId,
            operationId,
            actor,
            now,
            detail({
              minutes: { before: null, after: current.minutes },
              intensity: { before: null, after: current.intensity },
              modality: { before: null, after: current.modality },
              preferred_weekday: {
                before: null,
                after: current.preferred_weekday ?? null,
              },
              status: { before: null, after: "active" },
            }),
          ),
        );
        continue;
      }
      if (original.status === "active" && current.status === "removed") {
        events.push(
          this.event(
            "PLAN_CARDIO_SESSION_REMOVED",
            sessionId,
            operationId,
            actor,
            now,
            detail({ status: { before: "active", after: "removed" } }),
          ),
        );
        continue;
      }
      const fields: Record<string, { before: unknown; after: unknown }> = {};
      for (const key of ["minutes", "intensity", "modality"] as const)
        if (original[key] !== current[key])
          fields[key] = { before: original[key], after: current[key] };
      if (
        (original.preferred_weekday ?? null) !==
        (current.preferred_weekday ?? null)
      )
        fields.preferred_weekday = {
          before: original.preferred_weekday ?? null,
          after: current.preferred_weekday ?? null,
        };
      // A name change is recorded as a change without its text.
      if (original.session_name !== current.session_name)
        fields.session_name = { before: null, after: null };
      if (!Object.keys(fields).length)
        fields.row_revision = {
          before: original.row_revision,
          after: current.row_revision,
        };
      events.push(
        this.event(
          "PLAN_CARDIO_SESSION_UPDATED",
          sessionId,
          operationId,
          actor,
          now,
          detail(fields),
        ),
      );
    }
    return events;
  }

  /**
   * One event per mobility session this operation created, changed or
   * removed. Kind, minutes, counts and status only: never a name, an exercise
   * list or any free text.
   */
  private mobilityEvents(
    model: DraftModel,
    operationId: string,
    actor: Actor,
    now: string,
    previous: number | null,
    next: number,
  ): AuditEvent[] {
    const events: AuditEvent[] = [];
    for (const state of [...model.mobilitySessions.values()].sort((a, b) =>
      a.current.session_id < b.current.session_id ? -1 : 1,
    )) {
      const { original, current } = state;
      if (original === current) continue;
      const sessionId = current.session_id;
      const detail = (
        fields: Record<string, { before: unknown; after: unknown }>,
      ) => ({ previous, next, fields });
      if (!original) {
        if (current.status !== "active") continue;
        events.push(
          this.event(
            "MOBILITY_SESSION_CREATED",
            sessionId,
            operationId,
            actor,
            now,
            detail({
              kind: { before: null, after: current.kind },
              minutes: { before: null, after: current.minutes },
              exercises: {
                before: null,
                after: current.template.exercise_ids.length,
              },
              status: { before: null, after: "active" },
            }),
          ),
        );
        continue;
      }
      if (original.status === "active" && current.status === "removed") {
        events.push(
          this.event(
            "MOBILITY_SESSION_REMOVED",
            sessionId,
            operationId,
            actor,
            now,
            detail({ status: { before: "active", after: "removed" } }),
          ),
        );
        continue;
      }
      const fields: Record<string, { before: unknown; after: unknown }> = {};
      if (original.minutes !== current.minutes)
        fields.minutes = { before: original.minutes, after: current.minutes };
      if (original.placement !== current.placement)
        fields.placement = {
          before: original.placement,
          after: current.placement,
        };
      if (original.weekdays.length !== current.weekdays.length)
        fields.weekdays = {
          before: original.weekdays.length,
          after: current.weekdays.length,
        };
      if (
        original.template.exercise_ids.length !==
        current.template.exercise_ids.length
      )
        fields.exercises = {
          before: original.template.exercise_ids.length,
          after: current.template.exercise_ids.length,
        };
      // A name change is recorded as a change without its text.
      if (original.session_name !== current.session_name)
        fields.session_name = { before: null, after: null };
      if (!Object.keys(fields).length)
        fields.row_revision = {
          before: original.row_revision,
          after: current.row_revision,
        };
      events.push(
        this.event(
          "MOBILITY_SESSION_UPDATED",
          sessionId,
          operationId,
          actor,
          now,
          detail(fields),
        ),
      );
    }
    return events;
  }

  /* --------------------------------------------------------- named wrappers */

  createTrainingPlan(input: unknown, context?: unknown) {
    return this.execute("create_training_plan", input, context);
  }
  createPlanVersion(input: unknown, context?: unknown) {
    return this.execute("create_plan_version", input, context);
  }
  updatePlanDraft(input: unknown, context?: unknown) {
    return this.execute("update_plan_draft", input, context);
  }
  activateTrainingPlan(input: unknown, context?: unknown) {
    return this.execute("activate_training_plan", input, context);
  }
  /**
   * The open drafts created by requests with this id prefix, by the stored
   * receipts, without the versions in `except`. How the setup tells its own
   * proposals from drafts the user made elsewhere. `edited`: changed since.
   */
  async openDraftsOf(
    requestPrefix: string,
    except: ReadonlySet<string>,
    context?: unknown,
  ) {
    await this.actor(context);
    // The data first: within one request it is read anyway.
    const open = draftPlans(
      hideTemporary(await this.options.store.read()),
    ).filter((plan) => !except.has(plan.plan_version_id));
    if (!open.length) return [];
    const created = new Set(
      await this.options.store.plansCreatedBy(requestPrefix),
    );
    return open
      .filter((plan) => created.has(plan.plan_version_id))
      .map(
        ({
          plan_version_id,
          row_revision,
          created_at_utc,
          updated_at_utc,
          week_scaffold,
        }) => ({
          plan_version_id,
          row_revision,
          created_at_utc,
          edited: Date.parse(updated_at_utc) > Date.parse(created_at_utc),
          // Built by Arnold from the answers; not a plan the user brought.
          planned: week_scaffold?.kind === "planned",
        }),
      );
  }

  archivePlanDraft(input: unknown, context?: unknown) {
    return this.execute("archive_plan_draft", input, context);
  }
}

export { PlanError };
