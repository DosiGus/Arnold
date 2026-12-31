/**
 * `OnboardingService` — the one place that changes an onboarding session.
 *
 * Every setup operation in the product goes through here, whether it arrives
 * from a ChatGPT turn or from a click in the wizard. The MCP tools are thin
 * wrappers and the React app holds no onboarding rule of its own, so a rule
 * written here cannot be bypassed by a UI that forgot about it. There is no
 * second, chat-only copy of the profile: §9 of the task forbids it, and the
 * reason is simply that a chat transcript is not a database.
 *
 * The invariants this service is responsible for:
 *
 *   - the setup is found through the verified identity, never through an
 *     argument: no tool takes or returns a setup id or secret (D-11);
 *   - no status moves except through `transitionOnboarding`;
 *   - a write states the revision it was built on, and anything else is
 *     refused rather than overwritten;
 *   - a repeated `request_id` returns the stored outcome instead of acting
 *     twice;
 *   - the training plan is owned by `TrainingPlanService`. This service stores
 *     a reference, never a plan structure, and never activates anything;
 *   - a confirmation binds one plan version *and* one revision, and is void the
 *     moment the draft moves on — including when it is moved by the plan editor
 *     without onboarding being involved;
 *   - `COMPLETED` is reached only through `finishSetup`, which activates
 *     exactly the confirmed plan first;
 *   - where the caller is a verified account (`access.perOwner`), the setup
 *     belongs to that account: one open setup per user, found again in any
 *     new chat, and never started again once it is completed.
 *
 * Onboarding state lives in its own repository, never in the six Arnold tables
 * (`CONFIG.onboarding_storage = BACKEND_ONLY`).
 */
import { builtInHintKeys } from "../../shared/plan-hint-keys.js";
import { createHash } from "node:crypto";
import {
  addedSetupGoals,
  chosenSetupGoals,
  suggestionsForSetup,
  type SetupGoal,
} from "../../shared/setup-goals.js";
import { SETUP_TIME_ZONE } from "../workout/start-weight.js";
import { logServerError } from "../tool-log.js";
import { recoveryFor } from "../../shared/write-recovery.js";
import type {
  ArnoldDataset,
  ArnoldExercise,
} from "../../shared/arnold-schema-v1.js";
import {
  HANDOFF_STATUSES,
  ONBOARDING_CONTRACT,
  ONBOARDING_SCHEMA_VERSION,
  OnboardingResponseSchema,
  OnboardingErrorCodeSchema,
  OnboardingStateSchema,
  OnboardingToolInputs,
  canBuildOnboardingPlanDirectly,
  experienceOf,
  modulesOf,
  splitsForDays,
  stepForStatus,
  WEEKDAYS,
  PlanCardInputSchema,
  PlanCardSchema,
  type AddedGoal,
  type HandoffStatus,
  type PlanCard,
  type PlanInsights,
  type PlanProposalDetails,
  type ProposalWarmup,
  type OnboardingErrorCode,
  type OnboardingHandoff,
  type BodyArea,
  type OnboardingProfile,
  type OnboardingProfilePatch,
  type OnboardingRun,
  type Training,
  type OnboardingResponse,
  type OnboardingState,
  type OnboardingStep,
  type OnboardingToolName,
} from "../../shared/onboarding-contract.js";
import type {
  PlanValidationResult,
  TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import type { MobilityPreference } from "../../shared/mobility-contract.js";
import type { TrainingPlanService } from "../plan/service.js";
import {
  uuid7,
  type AuditEvent,
  type AuditLogRepository,
} from "../workout/infrastructure.js";
import {
  OnboardingAccessError,
  createSessionToken,
  fingerprintToken,
  type OnboardingAccessControl,
  type OnboardingPrincipal,
} from "./access.js";
import {
  dayBudgetProblem,
  weekOf,
  mergeProfile,
  missingRequiredFields,
  buildProgress,
  exerciseChoices,
  isProfileComplete,
  firstOpenStep,
  validateProfile,
  validateProposalAgainstProfile,
  runSetupState,
  wantsRunning,
  wantsStrength,
  openQuestions,
} from "./profile.js";
import {
  RepositoryConflictError,
  isExpired,
  type HealthNoticeRow,
  type OnboardingRecord,
  type OnboardingStateRepository,
} from "./repository.js";
import {
  allowedEvents,
  transitionOnboarding,
  type OnboardingEvent,
  type OnboardingMachineState,
  type TransitionEffect,
} from "./state-machine.js";
import {
  loadEstimates,
  loadFloorFor,
  startLoadFor,
  withStartLoads,
} from "./start-loads.js";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../shared/health-notice.js";
import {
  BODY_CONSENT_REQUIRED_DE,
  BODY_CONSENT_TEXT_VERSION,
  hasBodyConsent,
  statesBodyData,
  withoutBodyData,
} from "../../shared/body-consent.js";
import {
  MIN_AGE_YEARS,
  SESSION_SHORT_BELOW_RATIO,
  SETS_BELOW_MINIMUM_HINT,
} from "../../analytics/planner/constants.js";
import type { DraftStartLoads } from "../plan/service.js";
import type { PlannerProfileResult } from "../plan/planner-profile.js";
import {
  BriefInputMissingError,
  buildBriefV2,
  namedLifts,
} from "./brief-v2.js";
import { keepNamedLifts } from "./named-lifts.js";
import { createPlannerProfileSource } from "./planner-source.js";
import { warmupSets } from "../../analytics/warmup.js";
import { weightStep } from "../../analytics/progression.js";
import {
  highLoadIds,
  traitRowOf,
  mediumLoadAreas,
} from "../../analytics/planner/exercise-traits.js";
import {
  equipmentOk,
  placeOfWeekday,
} from "../../analytics/planner/candidates.js";
import {
  sparedAreasOn,
  tempAreaNotes,
} from "../../analytics/planner/protect-temp.js";
import { sparedAreaLoads } from "../plan/spared-areas.js";
import { appliesAt, currentAdjustments } from "../plan/adjustment-rules.js";
import {
  ExerciseAlternativesInputSchema,
  ExerciseAlternativesSchema,
  type ExerciseAlternatives,
} from "../../shared/exercise-alternatives-contract.js";
import { wantsFatLoss } from "../../shared/onboarding-profile.js";
import {
  MUSCLE_GROUPS,
  MUSCLE_GROUP_LABEL,
  MUSCLE_GROUP_OF,
  MUSCLE_LABEL,
  type Muscle,
  type MuscleGroup,
  exercisesFor,
  STARTER_EXERCISES,
  starterExercise,
} from "../../shared/exercise-starter-catalog.js";
import {
  PLAN_INSIGHTS_VERSION,
  planSummaryOf,
  strengthMinutesWanted,
  buildPlanInsights,
} from "../../analytics/plan-insights.js";
import {
  deriveRuleInput,
  evaluatePlan,
} from "../../analytics/plan-rules/evaluate.js";
import { cardDaysOf } from "../../analytics/plan-rules/card-week.js";
import { volumeCounter } from "../../analytics/plan-rules/rules-volume.js";
import {
  focusGroupsOf,
  withPlannedTarget,
} from "../../analytics/planner/template-volume.js";
import { planWhyOf } from "../../analytics/planner/why.js";
import { runnerStrengthOf } from "../../analytics/planner/template-runner.js";
import { planRunSteps } from "../../analytics/running/plan-run-steps.js";
import { runLengthLevelOf } from "../../analytics/planner/template-runs.js";
import { planLimitsOf } from "../../analytics/planner/plan-limits.js";
import { countsAsHard } from "../../analytics/planner/run-classes.js";
import { storedPlacesOf } from "../../analytics/planner/template.js";
import { focusGainOf } from "../../analytics/planner/focus-gain.js";
import {
  cappedPullUpReps,
  FREE_PULL_UPS,
  pullUpTooHard,
} from "../../analytics/start-load.js";
import { MAX_ALTERNATIVES } from "../../analytics/planner/alternatives.js";
import { harderThanAvoided } from "../../analytics/planner/ladder.js";
import { planAlternatives } from "../plan/swaps.js";
import { shownPullUps } from "../plan/shown-pull-ups.js";
import type { IsoWeekday, VolumeGroup } from "../../analytics/planner/types.js";
import {
  buildPlanFromPicks,
  easePullUps,
  type BuiltExercise,
  type BuiltPlan,
} from "../plan/build-from-picks.js";
import {
  keptDayNotes,
  asStored,
  checkTimezone,
  draftWeekState,
  planUnderCheck,
} from "../plan/plan-under-check.js";
import { blockingReasons, refusalText } from "../plan/validation.js";
import { catalogForPlanner, plannerStateFor } from "../plan/planner-profile.js";
import {
  buildStoredScaffold,
  canonical,
  type PlannedScaffold,
} from "../plan/scaffold.js";
import { groupedRunRoutines } from "../run/routine.js";
import { localDay } from "../run/views.js";
import { returnWeekMinutes, scaffoldFocus } from "../run/week.js";
import type {
  PlanWriteResponse,
  TrainingSessionInput,
} from "../../shared/plan-contract.js";

export class OnboardingError extends Error {
  constructor(
    readonly code: OnboardingErrorCode,
    message: string,
    readonly retryable = false,
    readonly details: string[] = [],
  ) {
    super(message);
    this.name = "OnboardingError";
  }
}

/** Detail of a refusal whose message is the day budget's (`dayBudgetOf`). */
export const DAY_BUDGET_DETAIL = "day_budget";

const fail = (
  code: OnboardingErrorCode,
  message: string,
  details: string[] = [],
) => new OnboardingError(code, message, false, details);

export interface OnboardingServiceOptions {
  setupFinishAvailable?: boolean;
  repository: OnboardingStateRepository;
  access: OnboardingAccessControl;
  /** Task 005. Absent means this deployment cannot hold a plan draft. */
  plans?: TrainingPlanService;
  /** Read path for the exercise catalog. Never written by this service. */
  read: () => Promise<ArnoldDataset>;
  /** The tracker a plan draft is created on. A fixture tracker before Task 007. */
  trackerId: string;
  /** Task 004 audit log, reused rather than duplicated. */
  audit?: AuditLogRepository;
  /** Session lifetime. Default 24 hours. */
  sessionTtlMs?: number;
  /**
   * An external "this account is set up" check, where a deployment has one.
   * Without it, a completed onboarding session is the evidence.
   */
  setupComplete?: () => Promise<boolean>;
  /**
   * Stores the body weight from the Person card as the first measurement
   * once the setup is finished, through the workout service's own write path.
   * Absent where a deployment keeps no training data.
   */
  recordStartWeight?: (
    weightKg: number,
    requestId: string,
    context: unknown,
  ) => Promise<void>;
  /**
   * Deletes the body weight entries and body weight goals when the consent to
   * body data ends. Absent where a deployment keeps no training data.
   */
  eraseBodyData?: () => Promise<void>;
  /**
   * Hands the run details of a running goal to the run service once the
   * setup is finished (the run profile cannot be written before). Throws when
   * the run service refused. Absent where a deployment keeps no run data.
   */
  recordRunProfile?: (
    run: OnboardingRun,
    sessionId: string,
    context: unknown,
    /** A finished setup was changed: only these run answers are written. */
    changed?: readonly string[],
  ) => Promise<void>;
  /**
   * Takes the run and the mobility profile back from the answers `from` to
   * those of `to`, only where they still hold what `from` wrote. Throws when
   * a service refused.
   */
  restoreProfiles?: (
    from: Training,
    to: Training,
    context: unknown,
  ) => Promise<void>;
  /**
   * Hands the mobility answer to the mobility service once the setup is
   * finished and the plan is active. Called whenever the profile holds a
   * mobility answer, a "no" included, so the question is never asked again.
   * Throws when the mobility service refused. Absent where a deployment keeps
   * no mobility data.
   */
  recordMobilityProfile?: (
    preference: MobilityPreference,
    onboardingSessionId: string,
    context: unknown,
    /** The mat answer of the setup (D-07); absent when not given. */
    hasMat?: boolean,
  ) => Promise<void>;
  /**
   * Creates the goals the user kept on the plan proposal once the setup is
   * finished. Absent where a deployment keeps no training data.
   */
  recordSetupGoals?: (
    goals: readonly SetupGoal[],
    onboardingSessionId: string,
    context: unknown,
  ) => Promise<void>;
  clock?: () => Date;
  id?: () => string;
}

/** Default setup lifetime: long enough to finish, short enough not to linger. */
export const DEFAULT_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The entry in `applied` that says the brief of the current plan request was
 * read; its value is the revision of that request. Stored there so it needs no
 * new column or field.
 */
const BRIEF_READ = "arnold:brief-read";

/** The entry in `applied` with the revision the last proposal produced. */
const PROPOSED = "arnold:proposed";

/**
 * Planner v2 (W4-03, Handbuch 4.6 "Profil und Gerüst"): the entry in
 * `applied` that says a brief with these inputs (`week_plan.inputs_hash`)
 * was read; its value is the revision at that read. The proposal rebuilds the
 * scaffold and finds its hash here, or the answers changed since the brief.
 */
const briefHashKey = (hash: string) => `arnold:brief:${hash.slice(0, 32)}`;

/** The answer to a proposal built on answers that changed after the brief. */
const STALE_BRIEF =
  "Die Angaben haben sich seit dem Brief geändert (week_plan.inputs_hash passt nicht mehr). Für einen Arnold-Plan build_onboarding_plan verwenden; ein Brief ist dafür nicht nötig. Es wurde nichts gespeichert.";

/** A planner that throws or answers nothing ends the call (Handbuch 4.6). */
const plannerFailed = () =>
  fail(
    "PLANNER_FAILED",
    "Arnold konnte die Trainingswoche gerade nicht planen. Es wurde nichts gespeichert.",
  );

/** Display names of the check's volume groups that the setup card lacks. */
const VOLUME_GROUP_LABEL: Partial<Record<VolumeGroup, string>> = {
  // The words of the focus question and of the check's findings.
  legs_front: "Beine vorn",
  legs_back: "Beine hinten",
  calves: "Waden",
};

/** Findings that say heavy legs and a hard or long run came too close. */
const LEG_SPACING_CODES = new Set<string>([
  "hard_run_after_heavy_legs",
  "run_inside_heavy_leg_session",
  "hard_run_same_day_heavy_legs",
  "long_run_next_to_heavy_legs",
  "hard_run_before_heavy_legs",
  "long_run_before_heavy_legs",
]);

/** Errors of the plan service that keep their code in the setup. */
const PLAN_ERRORS_KEPT = new Set<OnboardingErrorCode>([
  "OVERRIDE_NOT_ALLOWED",
  "OVERRIDE_REASON_MISSING",
  "OVERRIDE_LIMIT_EXCEEDED",
  "PLANNER_FAILED",
  "PERMISSION_DENIED",
  "STORAGE_UNAVAILABLE",
]);

/**
 * The open findings of a plan check (hard, and overridable without an
 * exception) as lines with message and fix, then any other blocking error:
 * every one, never only the first (C2 8 Nr. 15).
 */
function blockingLines(validation: PlanValidationResult): string[] {
  const open = (validation.findings ?? []).filter(
    (f) =>
      f.class === "hard" || (f.class === "overridable" && f.status === "open"),
  );
  return [
    ...open.map(
      (f) =>
        `${f.code}: ${f.message_de}${f.fix_hint_de ? ` Lösung: ${f.fix_hint_de}` : ""}${
          f.class === "overridable"
            ? " (Eine Ausnahme ist möglich, nur auf ausdrücklichen Wunsch des Nutzers mit seinem Wortlaut in overrides.)"
            : ""
        }`,
    ),
    ...validation.errors
      .filter((e) => e.code !== "PLAN_RULE_VIOLATION")
      .map((e) => `${e.code}: ${e.message}`),
  ];
}

/**
 * A second own proposal this soon after the first one, with nothing else done
 * in between, is the same chat request sent twice ("Noch einmal anfragen"),
 * not a new plan.
 */
export const DUPLICATE_PROPOSAL_MS = 5 * 60 * 1000;

/** The exercise catalog, read at most once for one call. */
type Catalog = () => Promise<readonly ArnoldExercise[]>;
type SubmitProposalInput = ReturnType<
  (typeof OnboardingToolInputs)["submit_onboarding_plan_proposal"]["parse"]
>;

/** How many request ids a session remembers, so the map cannot grow forever. */
const APPLIED_LIMIT = 64;

const emptyProfile = (): OnboardingProfile => ({
  path: null,
  person: {},
  training: {
    primary_goal: null,
    experience: null,
    days_per_week: null,
    session_minutes: null,
    environment: null,
  },
  revision: 0,
  updated_at_utc: null,
});

export { mergeProfile } from "../../shared/onboarding-profile.js";

/**
 * The stored session as tools see it (D-11, D-20): no setup id, no tracker id
 * and no timestamps. The setup is addressed through the identity alone.
 */
function publicSession(
  session: OnboardingRecord["session"],
): OnboardingState["session"] {
  const {
    onboarding_session_id: _id,
    created_at_utc: _created,
    updated_at_utc: _updated,
    expires_at_utc: _expires,
    tracker_id: _tracker,
    plan_draft_reference: draft,
    confirmed_plan_reference: confirmed,
    last_error: lastError,
    ...rest
  } = session;
  const {
    proposed_at_utc: _proposed,
    answers_hash: _answers,
    ...draftRef
  } = draft ?? { proposed_at_utc: "", answers_hash: "" };
  const { confirmed_at_utc: _confirmed, ...confirmedRef } = confirmed ?? {
    confirmed_at_utc: "",
  };
  return {
    ...rest,
    profile: { ...rest.profile, updated_at_utc: null },
    plan_draft_reference: draft
      ? (draftRef as NonNullable<
          OnboardingState["session"]["plan_draft_reference"]
        >)
      : null,
    confirmed_plan_reference: confirmed
      ? (confirmedRef as NonNullable<
          OnboardingState["session"]["confirmed_plan_reference"]
        >)
      : null,
    last_error: lastError
      ? { code: lastError.code, message: lastError.message }
      : null,
  };
}

export const PLAN_OUTDATED =
  "Deine Angaben haben sich seit diesem Vorschlag geändert. Erstelle den Plan neu, dann kannst du ihn bestätigen.";

/**
 * The answers a plan is built from, as one hash. Not part of it: the health
 * notice, the consent, the goals (deselected or added) and the questions passed over,
 * which do not shape the plan.
 * An empty list says the same as no answer.
 */
function answersHash(profile: OnboardingProfile): string {
  const {
    health_notice: _notice,
    body_consent: _consent,
    ...person
  } = profile.person;
  const {
    goal_opt_out: _goals,
    added_goals: _added,
    skipped_questions: _skipped,
    ...training
  } = profile.training;
  const answered = (part: object) =>
    Object.fromEntries(
      Object.entries(part).filter(
        ([, value]) => !(Array.isArray(value) && value.length === 0),
      ),
    );
  return createHash("sha256")
    .update(
      canonical({ person: answered(person), training: answered(training) }),
    )
    .digest("hex");
}

/**
 * What to say about the temporary areas today. Arnold has no record of
 * pain-free sessions, so it never claims any: only the advice from day 8 on.
 */
const sparedNotesOf = (
  person: OnboardingProfile["person"] | undefined,
  today: string,
): string[] =>
  tempAreaNotes(person?.protect_areas_temp ?? [], today, {}).map(
    (n) => n.message_de,
  );

/** The plan is confirmed, only the finish is missing. */
const awaitsFinish = (session: OnboardingRecord["session"]) =>
  session.confirmed_plan_reference !== null &&
  (session.status === "PLAN_CONFIRMED" || session.status === "READY_TO_FINISH");

/**
 * What can be taken back to the active plan: the training answers a plan is
 * built from. Never the person: weight, height, age and spared areas are
 * facts about the body, not wishes for a plan.
 */
const trainingHash = (profile: OnboardingProfile) =>
  answersHash({ ...profile, person: {} });

/**
 * A built draft whose answers have changed since: rebuild, never confirm.
 * A draft stored before the hash existed counts as outdated as soon as the
 * answers were saved after it.
 */
function planOutdated(session: OnboardingRecord["session"]): boolean {
  const draft = session.plan_draft_reference;
  if (session.status === "COMPLETED" || draft?.origin !== "ai_proposal")
    return false;
  if (draft.answers_hash !== undefined)
    return draft.answers_hash !== answersHash(session.profile);
  const saved = session.profile.updated_at_utc;
  return (
    saved !== null && Date.parse(saved) > Date.parse(draft.proposed_at_utc)
  );
}

/**
 * The exercises a card may offer, of the same sort of work: the catalog's and
 * the user's own (one that states no kind counts as strength).
 */
function offeredOf(
  excluded: ReadonlySet<string>,
  fast: boolean,
  catalog: readonly ArnoldExercise[],
) {
  const starters = STARTER_EXERCISES.filter(
    (e) => !excluded.has(e.exercise_id) && (e.kind !== "strength") === fast,
  ).map(({ exercise_id }) => {
    const hold_s = traitRowOf(exercise_id)?.hold_s;
    return { exercise_id, ...(hold_s ? { hold_s } : {}) };
  });
  const own = catalog
    .filter(
      (e) =>
        e.status === "active" &&
        !excluded.has(e.exercise_id) &&
        !starterExercise(e.exercise_id) &&
        ((e.kind ?? "strength") !== "strength") === fast,
    )
    .map((e) => ({
      exercise_id: e.exercise_id,
      name_de: e.name_de,
      equipment_label: e.equipment,
    }));
  return [...starters, ...own];
}

export class OnboardingService {
  readonly mode: "fixture" | "production";

  constructor(private options: OnboardingServiceOptions) {
    this.mode = options.access.mode;
    // Edits of the setup's draft fill unknown weights with the estimate
    // (OBP-005); the plan service asks, the profile stays here.
    options.plans?.useDraftStartLoads((context) =>
      this.draftStartLoads(context),
    );
    options.plans?.useLeftoverCleanup((created, context) =>
      this.archiveLeftovers(created, context),
    );
  }

  /**
   * The start weights for the caller's drafts, from the answers of their open
   * or finished setup, or null without one. The identity comes from the context
   * (token), never from an argument; a failing identity throws.
   */
  private async draftStartLoads(
    context: unknown,
  ): Promise<DraftStartLoads | null> {
    const principal = await this.establish(context);
    const record = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    // A cancelled or expired setup gives no answers to estimate from.
    if (
      !record ||
      (record.session.status !== "COMPLETED" && !this.resumable(record))
    )
      return null;
    await this.options.access.authorize(record, context);
    const profile = record.session.profile;
    return {
      estimate: (item, exercise) => startLoadFor(profile, exercise, item),
      reps: (item) => cappedPullUpReps(item, profile.training.known_pull_up),
    };
  }

  private now() {
    return (this.options.clock?.() ?? new Date()).toISOString();
  }
  private clock() {
    return this.options.clock?.() ?? new Date();
  }
  private newId(): string {
    return this.options.id?.() ?? uuid7();
  }

  /**
   * A reader of the catalog for one call: the first use reads, later uses get
   * the same rows. Never kept across calls, so never across users.
   */
  private catalogReader(): Catalog {
    let rows: Promise<readonly ArnoldExercise[]> | undefined;
    return () => (rows ??= this.readCatalog());
  }

  private async readCatalog(): Promise<readonly ArnoldExercise[]> {
    try {
      return (await this.options.read()).exercises;
    } catch {
      // A catalog that cannot be read must not break a profile answer. It only
      // limits what a proposal can reference, which validation then reports.
      return [];
    }
  }

  /* ------------------------------------------------------------ foundations */

  /**
   * Finds the caller's setup through the verified identity and authorizes it.
   *
   * There is no setup id in any input (D-11): the principal comes from the
   * token, the setup is that principal's latest one, and the stored owner is
   * checked against the principal once more. It fails closed with a code:
   * no setup (`SESSION_NOT_FOUND`), a cancelled one (`SESSION_CANCELLED`) or
   * an expired one (`SESSION_EXPIRED`). It never starts a new setup; only
   * `show_arnold_onboarding` does that.
   *
   * A completed setup opens (read-only by the state machine). A write whose
   * `request_id` this setup already applied opens even after it ended, so a
   * repeated request replays its stored outcome instead of failing.
   */
  private async open(
    context: unknown,
    requestId?: string,
  ): Promise<{ record: OnboardingRecord; principal: OnboardingPrincipal }> {
    const principal = await this.establish(context);
    const record = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    if (!record)
      throw fail(
        "SESSION_NOT_FOUND",
        "Es gibt keine offene Einrichtung. Öffne sie mit show_arnold_onboarding.",
      );
    try {
      await this.options.access.authorize(record, context);
    } catch (error) {
      if (error instanceof OnboardingAccessError)
        throw fail(error.code, error.message);
      throw fail("PERMISSION_DENIED", "Zugriff verweigert.");
    }
    if (requestId !== undefined && this.replay(record, requestId))
      return { record, principal };
    if (record.session.status === "CANCELLED")
      throw fail(
        "SESSION_CANCELLED",
        "Die Einrichtung wurde abgebrochen. Öffne eine neue mit show_arnold_onboarding.",
      );
    if (
      record.session.status === "EXPIRED" ||
      (record.session.status !== "COMPLETED" &&
        isExpired(record.session, this.clock()))
    )
      throw fail(
        "SESSION_EXPIRED",
        "Die Einrichtung ist abgelaufen. Öffne eine neue mit show_arnold_onboarding.",
      );
    return { record, principal };
  }

  /** The machine's view of a stored record. */
  private machineState(record: OnboardingRecord): OnboardingMachineState {
    return {
      status: record.session.status,
      step: record.session.current_step,
      path: record.session.profile.path,
      profile_complete: isProfileComplete(record.session.profile),
      has_plan_draft: record.session.plan_draft_reference !== null,
      has_confirmation: record.session.confirmed_plan_reference !== null,
      expired:
        record.session.status !== "COMPLETED" &&
        isExpired(record.session, this.clock()),
    };
  }

  /** One audit event, or none where this deployment keeps no audit log. */
  private auditEvent(
    event_type: AuditEvent["event_type"],
    record: OnboardingRecord,
    operationId: string,
    principal: OnboardingPrincipal,
    detail: {
      previous: number | null;
      next: number;
      fields?: Record<string, { before: unknown; after: unknown }>;
      reason?: string | null;
    },
  ): AuditEvent[] {
    if (!this.options.audit) return [];
    const fields = detail.fields ?? {
      revision: { before: detail.previous, after: detail.next },
    };
    return [
      {
        operation_id: operationId,
        event_type,
        // The onboarding session, never a person: there is no user identity to
        // record before Task 007, and none is invented here.
        entity_id: record.session.onboarding_session_id,
        at: this.now(),
        actor: principal.subject,
        previous_revision: detail.previous,
        new_revision: detail.next,
        result: "verified",
        changed_fields: Object.keys(fields),
        correction_reason: detail.reason ?? null,
        changes: fields,
      },
    ];
  }

  /**
   * Writes the audit events the repository did not already store together
   * with the session.
   */
  private async appendAudit(events: readonly AuditEvent[]) {
    if (events.length && !this.options.repository.auditInTransaction)
      await this.options.audit?.append(events);
  }

  /**
   * Applies the machine's effects to a record.
   *
   * Pure bookkeeping: the machine decides *that* a confirmation is void, this
   * decides what the stored record then looks like.
   */
  private applyEffects(
    record: OnboardingRecord,
    effects: readonly TransitionEffect[],
  ): { record: OnboardingRecord; invalidated: boolean } {
    let session = record.session;
    // "Invalidated" means a standing release stopped standing, whether the
    // record was dropped or merely superseded. Both are audited.
    let invalidated =
      effects.includes("handoff_superseded") &&
      session.confirmed_plan_reference !== null;
    for (const effect of effects) {
      if (effect === "clear_confirmation") {
        invalidated ||= session.confirmed_plan_reference !== null;
        session = { ...session, confirmed_plan_reference: null };
      }
      if (effect === "clear_plan_draft")
        session = { ...session, plan_draft_reference: null };
      if (effect === "handoff_ready")
        session = { ...session, handoff_status: "ready_to_finish" };
      if (effect === "handoff_not_ready")
        session = { ...session, handoff_status: "not_ready" };
      if (effect === "handoff_superseded")
        session = { ...session, handoff_status: "superseded" };
    }
    return { record: { ...record, session }, invalidated };
  }

  /**
   * Runs one event through the machine and writes the result.
   *
   * Every status change in the service funnels through this, which is why a new
   * operation cannot forget the revision check, the effects or the audit event.
   */
  private async commit(
    record: OnboardingRecord,
    event: OnboardingEvent,
    options: {
      principal: OnboardingPrincipal;
      operationId: string;
      auditEvent: AuditEvent["event_type"];
      /** Applied after the transition, before the write. */
      mutate?: (session: OnboardingRecord) => OnboardingRecord;
      step?: OnboardingStep;
      fields?: Record<string, { before: unknown; after: unknown }>;
      reason?: string | null;
      /** Stored in the same transaction as the session (D-170, I-24). */
      healthNotice?: HealthNoticeRow;
    },
  ): Promise<OnboardingRecord> {
    const transition = transitionOnboarding(this.machineState(record), event);
    if (!transition.ok)
      throw fail(transition.error.code, transition.error.message);

    const previousRevision = record.session.revision;
    const applied = this.applyEffects(record, transition.effects);
    const invalidated = applied.invalidated;
    let next = applied.record;
    next = {
      ...next,
      session: {
        ...next.session,
        status: transition.state.status,
        current_step: options.step ?? transition.state.step,
        updated_at_utc: this.now(),
        revision: previousRevision + 1,
        last_error: null,
      },
    };
    if (options.mutate) next = options.mutate(next);
    next = {
      ...next,
      applied: {
        ...this.trimApplied(next.applied),
        [options.operationId]: next.session.revision,
      },
    };

    const events = [
      ...this.auditEvent(
        options.auditEvent,
        next,
        options.operationId,
        options.principal,
        {
          previous: previousRevision,
          next: next.session.revision,
          fields: options.fields,
          reason: options.reason ?? null,
        },
      ),
      // A voided confirmation is its own audited fact: it is the trace that
      // shows an approved revision stopped being approved, and when.
      ...(invalidated
        ? this.auditEvent(
            "ONBOARDING_CONFIRMATION_INVALIDATED",
            next,
            options.operationId,
            options.principal,
            {
              previous: previousRevision,
              next: next.session.revision,
              fields: {
                confirmed_plan_reference: {
                  before:
                    record.session.confirmed_plan_reference?.row_revision ??
                    null,
                  after: null,
                },
              },
            },
          )
        : []),
    ];
    // Where the backend can, session and audit are one transaction: an
    // interruption leaves both or neither, never a half-stored step.
    const stored = await this.options.repository.updateSession(
      next,
      previousRevision,
      events,
      options.healthNotice,
    );
    await this.appendAudit(events);
    return stored;
  }

  /** Keeps the newest request ids only, so an old session cannot grow unbounded. */
  private trimApplied(applied: Record<string, number>): Record<string, number> {
    const entries = Object.entries(applied);
    if (entries.length < APPLIED_LIMIT) return applied;
    return Object.fromEntries(
      entries.sort(([, a], [, b]) => a - b).slice(-(APPLIED_LIMIT - 1)),
    );
  }

  /* ------------------------------------------------------------- projection */

  /** The draft or confirmed version this session points at, as the plan service sees it. */
  private async referencedPlan(record: OnboardingRecord): Promise<{
    plan: TrainingPlanVersion | null;
    validation: PlanValidationResult | null;
  }> {
    // A superseded confirmation is retained as history. During setup it must
    // never hide a newer proposal (which may have the same row revision).
    const reference =
      record.session.status === "COMPLETED"
        ? (record.session.confirmed_plan_reference ??
          record.session.plan_draft_reference)
        : (record.session.plan_draft_reference ??
          record.session.confirmed_plan_reference);
    if (!reference || !this.options.plans)
      return { plan: null, validation: null };
    try {
      return await this.options.plans.getPlan({
        plan_version_id: reference.plan_version_id,
      });
    } catch {
      // A draft that disappeared is reported as absent rather than as an
      // exception: the handoff check below turns that into a clear refusal.
      return { plan: null, validation: null };
    }
  }

  /**
   * The handoff, recomputed from the current draft on every read.
   *
   * This is the defensive half of "a change voids the confirmation". The plan
   * editor can legitimately change a draft through the plan tools without the
   * onboarding service seeing the event, so the stored confirmation is checked
   * against the draft's revision *as it is now*. A drifted revision is reported
   * as `superseded`, never silently handed to Task 007.
   */
  private handoffFor(
    record: OnboardingRecord,
    plan: TrainingPlanVersion | null,
  ): OnboardingHandoff {
    const confirmation = record.session.confirmed_plan_reference;
    const base = {
      confirmed_plan_version_id: confirmation?.plan_version_id ?? null,
      confirmed_plan_revision: confirmation?.row_revision ?? null,
      profile_revision: confirmation?.profile_revision ?? null,
      current_plan_revision: plan?.row_revision ?? null,
      finish_pending: record.session.status !== "COMPLETED",
    };
    if (record.session.status === "COMPLETED")
      return {
        ...base,
        status: "completed",
        blocked_reason: null,
      };
    // An outdated draft can only be rebuilt: never ask to confirm it again.
    if (planOutdated(record.session))
      return {
        ...base,
        status: confirmation ? "superseded" : "not_ready",
        blocked_reason: PLAN_OUTDATED,
      };
    if (!confirmation)
      return {
        ...base,
        status: "not_ready",
        blocked_reason:
          "Es liegt noch keine Bestätigung eines Trainingsplans vor.",
      };
    if (!plan)
      return {
        ...base,
        status: "superseded",
        blocked_reason:
          "Der bestätigte Planentwurf ist nicht mehr abrufbar. Bitte einen neuen Plan erstellen und bestätigen.",
      };
    if (plan.plan_version_id !== confirmation.plan_version_id)
      return {
        ...base,
        status: "superseded",
        blocked_reason:
          "Es liegt ein neuer Planvorschlag vor. Bitte prüfe und bestätige diese Planversion.",
      };
    if (plan.row_revision !== confirmation.row_revision)
      return {
        ...base,
        status: "superseded",
        blocked_reason: `Der Plan wurde nach der Bestätigung geändert (bestätigt: Revision ${confirmation.row_revision}, aktuell: Revision ${plan.row_revision}). Bitte erneut prüfen und bestätigen.`,
      };
    // The plan was released *for a given profile*. Changed answers mean the
    // release no longer describes what the user asked for, even though no row
    // of the plan moved — so the confirmation lapses just the same.
    if (record.session.profile.revision !== confirmation.profile_revision)
      return {
        ...base,
        status: "superseded",
        blocked_reason:
          "Du hast deine Angaben nach der Bestätigung geändert. Bitte sieh dir den Plan noch einmal an und bestätige ihn erneut.",
      };
    if (
      record.session.status !== "PLAN_CONFIRMED" &&
      record.session.status !== "READY_TO_FINISH"
    )
      return {
        ...base,
        status: "not_ready",
        blocked_reason: "Die Einrichtung ist nicht im Übergabezustand.",
      };
    return {
      ...base,
      status: "ready_to_finish",
      blocked_reason: null,
    };
  }

  /** Whether the run details the running module needs have been answered. */
  private runSetup(profile: OnboardingProfile) {
    return runSetupState(profile.training);
  }

  /** The stored confirmation of the current notice text, planner v2 only. */
  private async earlierNotice(
    owner: string,
  ): Promise<HealthNoticeRow | undefined> {
    return this.options.repository.findHealthNotice(
      owner,
      HEALTH_NOTICE_TEXT_VERSION,
    );
  }

  /**
   * Planner v2 only (R-F1-02/-03/-07, I-24): no plan without the answers of
   * the new route. Underage and a missing or outdated health notice are named
   * by their own codes; a missing run placement is an incomplete profile.
   */
  private assertPlannerReady(profile: OnboardingProfile) {
    this.assertAdult(profile);
    const missing = missingRequiredFields(profile);
    if (missing.includes("person.health_notice"))
      throw fail(
        "HEALTH_NOTICE_REQUIRED",
        `Vor dem Plan braucht Arnold die Bestätigung des Gesundheitshinweises (aktuelle Fassung), dass du mindestens ${MIN_AGE_YEARS} Jahre alt bist, und deine Zustimmung zu den Nutzungsbedingungen.`,
        ["person.health_notice: Bestätigung fehlt"],
      );
    if (missing.length > 0)
      throw fail(
        "PROFILE_INCOMPLETE",
        "Für einen Planvorschlag fehlen noch Pflichtangaben.",
        missing.map((field) => `${field}: fehlt`),
      );
  }

  /** Planner v2: no plan below the minimum age (D-172, AB-58). */
  private assertAdult(profile: OnboardingProfile) {
    const age = profile.person.age_years;
    if (age !== undefined && age < MIN_AGE_YEARS)
      throw fail(
        "AGE_BELOW_MINIMUM",
        `Arnold erstellt Pläne erst ab ${MIN_AGE_YEARS} Jahren. Es wurde nichts gespeichert und es entsteht kein Plan.`,
        ["person.age_years: unter dem Mindestalter"],
      );
  }

  private assertRunReady(profile: OnboardingProfile) {
    this.assertPlannerReady(profile);
    if (this.runSetup(profile).ready) return;
    throw fail(
      "PROFILE_INCOMPLETE",
      "Fürs Laufen fehlen noch die Laufangaben (Ziel und Trainingsstand: Läufe der letzten drei Monate und seit wann). Der Nutzer trägt sie in der Einrichtung beim Schritt Laufangaben ein.",
      ["run_profile: Laufangaben fehlen"],
    );
  }

  /** One onboarding state, as every caller sees it. */
  private async project(
    record: OnboardingRecord,
    catalog: Catalog = this.catalogReader(),
  ): Promise<OnboardingState> {
    const expired =
      record.session.status !== "COMPLETED" &&
      isExpired(record.session, this.clock());
    const { plan, validation } = await this.referencedPlan(record);
    const handoff = this.handoffFor(record, plan);
    const spared =
      record.session.status === "COMPLETED"
        ? await this.sparedAreas(record.session.profile)
        : undefined;
    const machine = this.machineState(record);
    const session = expired
      ? { ...record.session, status: "EXPIRED" as const }
      : record.session;
    const complete = isProfileComplete(session.profile);
    const runSetup = this.runSetup(session.profile);
    // Questions are moot once the setup has ended.
    const ended =
      session.status === "COMPLETED" ||
      session.status === "CANCELLED" ||
      session.status === "EXPIRED";
    return OnboardingStateSchema.parse({
      onboarding_contract: ONBOARDING_CONTRACT,
      session: {
        ...publicSession(session),
        // The stored handoff status is a cache; the recomputed one is the truth,
        // so a drifted draft is visible even before the next write.
        handoff_status: handoff.status,
      },
      progress: buildProgress(session.profile, {
        step: session.current_step,
        can_request_plan:
          complete &&
          runSetup.ready &&
          !expired &&
          allowedEvents(machine).includes("REQUEST_PLAN"),
        can_confirm_plan:
          !expired &&
          allowedEvents(machine).includes("CONFIRM_PLAN") &&
          !planOutdated(session) &&
          (validation?.valid ?? false),
      }),
      // The draft is judged by the plan check (plan_validation).
      validation: validateProfile(session.profile),
      plan,
      plan_validation: validation,
      handoff,
      allowed_events: expired ? ["CANCEL"] : allowedEvents(machine),
      ...(session.status === "WAITING_FOR_PLAN_PROPOSAL" &&
      record.applied[BRIEF_READ] === session.revision
        ? { plan_build_started: true as const }
        : {}),
      ...(plan && planOutdated(session)
        ? { plan_outdated: true as const }
        : {}),
      ...((await this.answersRestorable(record))
        ? { answers_restorable: true as const }
        : {}),
      ...(spared ? { spared_areas: spared } : {}),
      exercise_choices: exerciseChoices(session.profile),
      load_estimates: plan
        ? loadEstimates(plan, session.profile, await catalog())
        : [],
      split_options: splitsForDays(session.profile.training.days_per_week),
      run_setup: runSetup,
      open_questions: ended ? [] : openQuestions(session.profile, runSetup),
      plan_insights: plan
        ? await this.insightsFor(plan, session.profile, catalog)
        : null,
      proposal: plan
        ? proposalDetails(
            plan,
            session.profile,
            await catalog(),
            await this.protectedNow(session.profile),
          )
        : null,
      mode: this.mode,
      setup_finish_available: this.options.setupFinishAvailable ?? false,
      can_write_plan: Boolean(this.options.plans),
      resume: {
        durable: this.options.repository.durability !== "memory",
        cross_device: this.options.access.perOwner,
        note: this.options.access.perOwner
          ? "Deine Einrichtung ist mit deinem Konto gespeichert. Du kannst in jedem neuen Chat genau hier weitermachen."
          : this.options.repository.durability === "memory"
            ? "Dieser Einrichtungsstand gilt für die laufende Serversitzung."
            : "Dieser Einrichtungsstand bleibt auf diesem Server erhalten und kann mit demselben Sitzungsnachweis fortgesetzt werden.",
      },
    });
  }

  /**
   * The figures of the plan card (Handbuch 4.6 "Zahlen der Plankarte",
   * W4-03): from the scaffold and the plan check for a plan with a planned
   * scaffold, so card and check show the same ranges; a plan without one
   * (own plan, analysis) keeps the figures of `buildPlanInsights`.
   */
  private async insightsFor(
    plan: TrainingPlanVersion,
    profile: OnboardingProfile | null,
    catalog: Catalog,
  ): Promise<PlanInsights> {
    const checked = await this.checkedInsights(plan);
    if (checked) return checked;
    return planInsights(plan, profile, await catalog());
  }

  /**
   * The card figures from the check's own input (`deriveRuleInput`): weekly
   * sets as the check counts them against the range of the checked week
   * (target T of the week, allowed range of the template entry moved to T,
   * as `weekly_sets_out_of_tolerance` measures), leg load of each weekday
   * and planned minutes of the week's units. The week of a draft is the
   * whole week of its start (`draftWeekState`), as in the plan service.
   * Null for a plan without a planned scaffold. A failing planner fails the
   * read (PLANNER_FAILED); unknown sets stay out, never 0.
   */
  private async checkedInsights(
    plan: TrainingPlanVersion,
  ): Promise<PlanInsights | null> {
    let dataset: ArnoldDataset;
    try {
      dataset = await this.options.read();
    } catch {
      throw new OnboardingError(
        "STORAGE_UNAVAILABLE",
        "Die Trainingsdaten sind gerade nicht lesbar. Bitte gleich noch einmal versuchen.",
        true,
      );
    }
    const row = dataset.plans.find(
      (p) => p.plan_version_id === plan.plan_version_id,
    );
    const scaffold = asStored(row?.week_scaffold ?? null);
    if (!row || scaffold?.kind !== "planned") return null;
    const slot_ids = new Map<string, string>();
    for (const item of dataset.planItems)
      if (
        item.plan_version_id === row.plan_version_id &&
        item.status === "active" &&
        item.slot_id !== undefined
      )
        slot_ids.set(item.plan_item_id, item.slot_id);
    let input: ReturnType<typeof deriveRuleInput>;
    let findings: ReturnType<typeof evaluatePlan>["findings"] = [];
    try {
      const zone = checkTimezone(dataset);
      const now = this.clock();
      const state = plannerStateFor({
        template: scaffold.template,
        profile: scaffold.profile,
        dataset,
        timezone: zone,
        now,
        plan_start_local: localDay(
          row.activated_at_utc ?? now.toISOString(),
          zone,
        ),
      });
      const draft = row.status === "draft";
      const checked = planUnderCheck(
        plan,
        { slot_ids, scaffold },
        dataset.exercises,
      );
      // The card shows the plan's whole week, not what is left of it: an
      // active plan is read from the Monday too, with nothing done yet. Its
      // start moves to that Monday only in the week it started in, so later
      // weeks keep their place in the build-up.
      const whole = draftWeekState(state, scaffold.profile);
      const context = {
        week_state: draft
          ? whole
          : {
              ...whole,
              plan_start_date:
                state.plan_start_date < state.week_start_local
                  ? state.plan_start_date
                  : whole.plan_start_date,
            },
        version_state: draft ? ("draft" as const) : ("active" as const),
        hints_already_reported: [],
      };
      input = deriveRuleInput(checked, scaffold, scaffold.profile, context);
      findings = evaluatePlan(
        checked,
        scaffold,
        scaffold.profile,
        [],
        context,
      ).findings;
    } catch {
      throw plannerFailed();
    }

    // The sets the check judges by (slot credits of the planner, OR-60 c),
    // not the raw count of `input.weekly_sets`: card and finding then name
    // the same figure for a group.
    const counted = volumeCounter(input).setsOf(
      input.plan.sessions.flatMap((session) => session.items),
    );
    // What stands behind each figure: the positions and what they count.
    const counter = volumeCounter(input);
    const exercisesOf = (group: VolumeGroup) =>
      input.plan.sessions
        .flatMap((session) => session.items)
        .flatMap((item) => {
          const credit = counter.creditsOf(item)[group] ?? 0;
          const sets = counter.weekSetsOf(item);
          return credit > 0 && sets !== null && sets > 0
            ? [
                {
                  plan_item_id: item.plan_item_id,
                  sets,
                  counted: Math.round(credit * sets * 10) / 10,
                },
              ]
            : [];
        });
    const targets = input.week?.weekly_sets_target ?? {};
    const weekly_sets: PlanInsights["weekly_sets"] = [];
    const labelOf = (group: VolumeGroup) =>
      VOLUME_GROUP_LABEL[group] ??
      MUSCLE_GROUP_LABEL[group as keyof typeof MUSCLE_GROUP_LABEL] ??
      group;
    for (const group of Object.keys(targets) as VolumeGroup[]) {
      const sets = counted[group];
      // Unknown stays unknown: no row rather than 0 sets.
      if (sets === null || sets === undefined) continue;
      const entry = scaffold.template.weekly_sets[group];
      const range =
        entry === undefined
          ? null
          : withPlannedTarget(entry, targets[group] as number);
      // A group the check calls too low is never "in range" on the card: it
      // is shown against the whole usual frame the check measures it by, not
      // against the tolerance around the lower target of this week.
      const low = findings.some(
        (f) =>
          (f.code === "volume_below_range" ||
            f.code === "weekly_sets_below_minimum") &&
          f.scope.muscle_group === group,
      );
      let min = range?.allowed_min ?? null;
      let max = range?.allowed_max ?? null;
      if (low && entry !== undefined) {
        min = Math.max(SETS_BELOW_MINIMUM_HINT, entry.range_min);
        max = Math.max(entry.range_max, min);
      }
      weekly_sets.push({
        muscle_group: group,
        label: labelOf(group),
        sets: low ? Math.floor(sets) : Math.round(sets),
        min,
        max,
        note: null,
        exercises: exercisesOf(group),
      });
    }
    // A chosen focus without a weekly target (arms, core) still gets its row,
    // without a range.
    const legSplit = "legs_front" in targets || "legs_back" in targets;
    const focused = scaffold.profile.focus_muscle_groups.flatMap((name) =>
      name === "arms" || name === "calves"
        ? [name as VolumeGroup]
        : (focusGroupsOf(name, legSplit) ?? []),
    );
    for (const group of new Set(focused)) {
      const sets = counted[group];
      if (group in targets || sets === null) continue;
      weekly_sets.push({
        muscle_group: group,
        label: labelOf(group),
        sets: Math.round(sets ?? 0),
        min: null,
        max: null,
        note: null,
        exercises: exercisesOf(group),
      });
    }

    const known = new Set(dataset.exercises.map((e) => e.exercise_id));
    const active = plan.sessions.flatMap((s) =>
      s.exercises.filter((e) => e.status === "active"),
    );
    const uncounted = [
      ...new Set(
        active.map((e) => e.exercise_id).filter((id) => !known.has(id)),
      ),
    ];
    const sessionDay = new Map(
      plan.sessions.map((s) => [s.session_id, s.preferred_weekday ?? null]),
    );
    const routines = (plan.mobility_sessions ?? []).filter(
      (r) => r.status === "active",
    );
    const week: PlanInsights["week"] = [];
    // Minutes follow the plan as it is now, not the days of the scaffold.
    const days = cardDaysOf(input);
    const strength = plan.sessions.filter((s) =>
      s.exercises.some((e) => e.status === "active"),
    );
    const runs = (plan.run_sessions ?? []).filter((r) => r.status === "active");
    for (let day = 1 as IsoWeekday; day <= 7; day = (day + 1) as IsoWeekday) {
      // One entry per unit, so two on a day stay two.
      const kinds: Array<"strength" | "run" | "mobility"> = [
        ...strength
          .filter((s) => s.preferred_weekday === day)
          .map(() => "strength" as const),
        ...runs
          .filter((r) => r.preferred_weekday === day)
          .map(() => "run" as const),
      ];
      if (
        routines.some(
          (r) =>
            r.kind !== "morning" &&
            (r.weekdays.includes(day) ||
              (r.placement === "after_strength" &&
                !!r.after_session_id &&
                sessionDay.get(r.after_session_id) === day)),
        )
      )
        kinds.push("mobility");
      // OR-108: mobility after strength, the cardio finisher and the combined
      // run are voluntary extras; they are shown apart and do not add to the
      // minutes of the day.
      const { minutes, optional } = days[day - 1]!;
      week.push({
        weekday: day,
        kinds,
        leg_load: input.leg_load_by_weekday[day]?.level ?? "none",
        minutes,
        ...(optional > 0 ? { optional_minutes: optional } : {}),
      });
    }
    const morning = new Set<IsoWeekday>();
    for (const routine of routines)
      if (routine.kind === "morning")
        for (const day of routine.weekdays) morning.add(day as IsoWeekday);

    const budget = scaffold.profile.session_minutes;
    const strengthOverBudget = strength.flatMap(({ session_id }) => {
      const minutes = input.session_minutes[session_id]?.strength_minutes;
      return minutes != null && minutes > budget
        ? [{ session_id, minutes, budget }]
        : [];
    });
    const summed = planSummaryOf(
      week.map((entry, i) => ({
        ...entry,
        strength_minutes: days[i]!.strength_minutes,
        run_minutes: days[i]!.run_minutes,
      })),
      input.plan.cardio.map((c) => c.weekday),
    );
    const wanted = strengthMinutesWanted(
      summed.strength_minutes_per_session,
      budget,
    );
    const summary =
      wanted === null ? summed : { ...summed, strength_minutes_wanted: wanted };
    const strengthOnly = runs.length === 0 && input.plan.cardio.length === 0;
    // Kevin 05.12.2026: the plan in two sentences, from Arnold's figures.
    const why = planWhyOf(
      scaffold.template,
      scaffold.profile.session_minutes,
      Object.fromEntries(weekly_sets.map((r) => [r.muscle_group, r.sets])),
      scaffold.profile.focus_muscle_groups,
      {
        strength_sessions: strength.length,
        strength_days: summary.strength_days,
        runs: runs.filter((r) => !r.is_race).length,
        hard_runs: runs.filter((r) => !r.is_race && countsAsHard(r)).length,
        rest_days: summary.rest_weekdays.length,
        heavy_leg_days: week
          .filter((d) => d.leg_load === "heavy")
          .map((d) => d.weekday),
        // Only where it is the same figure as "Pro Einheit" on the card.
        minutes:
          strengthOnly && strength.length === summary.strength_days
            ? summary.minutes_per_session
            : null,
        leg_spacing_kept: !findings.some((f) => LEG_SPACING_CODES.has(f.code)),
        sets_in_range: weekly_sets.every(
          (r) =>
            (r.min === null || r.sets >= r.min) &&
            (r.max === null || r.sets <= r.max),
        ),
        focus_gained: focusGain(scaffold, dataset, active),
        focus_detail: scaffold.profile.focus_detail ?? [],
        runner_strength: runnerStrengthOf(
          catalogForPlanner(dataset),
          active.map((e) => e.exercise_id),
        ),
      },
    );
    const items = input.plan.sessions.flatMap((s) => s.items);
    const weeklyRuns = runs.filter((r) => !r.is_race);
    // Once a run is done the history says how the next week starts.
    const returnWeek = dataset.workouts.some(
      (w) => w.activity_type === "run" && w.status === "completed",
    )
      ? null
      : returnWeekMinutes(
          scaffold.profile.run,
          weeklyRuns,
          localDay(this.clock().toISOString(), SETUP_TIME_ZONE),
          scaffoldFocus(row) ?? (strength.length > 0 ? "strength" : "running"),
        );
    // A rebuild first says which of the user's days it kept.
    const keptDays = keptDayNotes(row);
    const limits = planLimitsOf(
      scaffold.template,
      scaffold.profile,
      {
        runs: weeklyRuns.length,
        run_weekdays: new Set(
          weeklyRuns.flatMap((r) =>
            r.preferred_weekday === null
              ? []
              : [r.preferred_weekday as IsoWeekday],
          ),
        ),
        strength_sessions: strength.length,
        patterns: new Set(
          items.flatMap((i) =>
            i.traits?.measure === "reps" ? [i.traits.pattern] : [],
          ),
        ),
        exercise_ids: new Set(items.map((i) => i.exercise_id)),
        uncovered_patterns: new Set(
          findings
            .filter((f) => f.code === "pattern_uncovered")
            .flatMap((f) => String(f.data?.patterns ?? "").split(/[,|]/))
            .filter(Boolean),
        ),
        ...longRunFact(weeklyRuns),
        hard_runs: weeklyRuns.filter((r) => countsAsHard(r)).length,
        ...(returnWeek !== null ? { return_week_min: returnWeek } : {}),
        ...(wanted !== null
          ? { short_strength_min: summed.strength_minutes_per_session! }
          : {}),
        weekly_sets_reached: weekly_sets.every(
          (r) => r.min === null || r.sets >= r.min,
        ),
        ...(weeklyRuns.length > 0 &&
        (scaffold.profile.run?.race_date ?? "") >=
          localDay(this.clock().toISOString(), SETUP_TIME_ZONE)
          ? { race_ahead: true }
          : {}),
        short_sessions: strength.flatMap((s) => {
          const minutes = input.session_minutes[s.session_id]?.strength_minutes;
          return s.preferred_weekday !== null &&
            minutes != null &&
            minutes < budget * SESSION_SHORT_BELOW_RATIO
            ? [{ weekday: s.preferred_weekday as IsoWeekday, minutes }]
            : [];
        }),
      },
      (id) =>
        dataset.exercises.find((e) => e.exercise_id === id)?.name_de ?? null,
    );
    const runRoutines = groupedRunRoutines(scaffold, plan.run_sessions);
    const runLevel = runLengthLevelOf(
      scaffold.profile.run,
      scaffold.profile.run?.run_level ?? "beginner",
    );
    const steps = runs.flatMap((r) => {
      const found = r.is_race ? null : planRunSteps(r, runLevel);
      return found ? [{ session_id: r.session_id, steps: found }] : [];
    });
    return {
      version: PLAN_INSIGHTS_VERSION,
      weekly_sets,
      uncounted_exercise_ids: uncounted,
      week,
      morning_weekdays: [...morning].sort((a, b) => a - b),
      ...(strengthOverBudget.length
        ? { strength_over_budget: strengthOverBudget }
        : {}),
      summary,
      ...(why ? { why_de: why } : {}),
      ...(limits.length || keptDays.length
        ? { limits_de: [...keptDays, ...limits].slice(0, 6) }
        : {}),
      ...(runRoutines.length
        ? {
            run_routines: runRoutines.map((r) => ({
              session_ids: r.sessions.map((s) => s.session_id),
              routine: r.routine,
            })),
          }
        : {}),
      ...(steps.length ? { run_steps: steps } : {}),
    };
  }

  /* ------------------------------------------------------------- operations */

  /**
   * Starts a setup, or continues one. No tool of its own: the chat and the
   * card start through `openOnboarding` (`show_arnold_onboarding`), which
   * begins the same way. This variant answers like a write, with a receipt.
   *
   * Resuming is tried first and deliberately falls back to a fresh session when
   * the old one is gone or expired: "Ich möchte Arnold einrichten" must never
   * end in an error because a previous attempt timed out.
   *
   * Behind a login the setup belongs to the account. An open setup is resumed
   * even without its secret (a new chat has none) and handed a fresh one; a
   * completed setup is refused with `ONBOARDING_ALREADY_COMPLETED`, because the
   * onboarding runs exactly once per user.
   */
  async startOnboarding(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run(
      "start_arnold_onboarding",
      raw,
      context,
      async (input) => {
        const begun = await this.begin(input, context);
        return { state: begun.state };
      },
      () => this.assertNotCompleted(context),
    );
  }

  private async begin(
    input: { request_id: string },
    context: unknown,
  ): Promise<{
    state: OnboardingState;
    resumed: boolean;
  }> {
    const principal = await this.establish(context);
    const latest = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    if (
      this.options.access.perOwner &&
      (latest?.session.status === "COMPLETED" || (await this.accountSetUp()))
    )
      throw this.alreadyDone();
    // One open setup per identity: it is continued, never doubled.
    if (
      latest &&
      latest.session.status !== "COMPLETED" &&
      this.resumable(latest)
    ) {
      const stored = await this.commit(
        latest,
        { type: "START" },
        {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_RESUMED",
        },
      );
      return { state: await this.project(stored), resumed: true };
    }

    // The column predates D-11: a random secret's hash, never handed out.
    const token = createSessionToken();
    const now = this.now();
    const fresh = emptyProfile();
    // A confirmation of the current text version, given earlier, still counts
    // (I-24): the user is not asked again for the same text.
    const earlier = await this.earlierNotice(principal.subject);
    const profile: OnboardingProfile = earlier
      ? { ...fresh, person: { ...fresh.person, health_notice: earlier } }
      : fresh;
    const record: OnboardingRecord = {
      session: {
        onboarding_session_id: `onb-${this.newId()}`,
        status: "COLLECTING_PROFILE",
        current_step: stepForStatus("COLLECTING_PROFILE", profile.path),
        schema_version: ONBOARDING_SCHEMA_VERSION,
        created_at_utc: now,
        updated_at_utc: now,
        expires_at_utc: new Date(
          this.clock().getTime() +
            (this.options.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS),
        ).toISOString(),
        // Revisions keep rising across the setups of one identity, so a card
        // never mistakes a new setup for an older state of the previous one.
        revision: (latest?.session.revision ?? 0) + 1,
        profile,
        plan_draft_reference: null,
        confirmed_plan_reference: null,
        handoff_status: "not_ready",
        last_error: null,
        tracker_id: this.options.trackerId,
      },
      token_fingerprint: fingerprintToken(token),
      owner_subject: principal.subject,
      applied: { [input.request_id]: (latest?.session.revision ?? 0) + 1 },
    };
    // Old sessions are collected on the way in rather than by a background
    // job, so an abandoned setup cannot pile up unnoticed.
    await this.options.repository.purge(this.clock()).catch(() => 0);
    const events = this.auditEvent(
      "ONBOARDING_STARTED",
      record,
      input.request_id,
      principal,
      { previous: null, next: record.session.revision },
    );
    const stored = await this.options.repository.createSession(record, events);
    await this.appendAudit(events);
    return { state: await this.project(stored), resumed: false };
  }

  private resumable(record: OnboardingRecord) {
    return (
      !isExpired(record.session, this.clock()) &&
      record.session.status !== "CANCELLED" &&
      record.session.status !== "EXPIRED"
    );
  }

  /** Refuses with ONBOARDING_ALREADY_COMPLETED when the account is set up. */
  private async assertNotCompleted(context?: unknown) {
    if (!this.options.access.perOwner) return;
    const principal = await this.establish(context);
    const latest = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    if (latest?.session.status === "COMPLETED" || (await this.accountSetUp()))
      throw this.alreadyDone();
  }

  /**
   * Whether the account itself is set up, independent of a stored session.
   * The completed session is deleted after the retention period (B15); the
   * setup must still run only once.
   */
  private async accountSetUp(): Promise<boolean> {
    return this.options.setupComplete
      ? await this.options.setupComplete()
      : false;
  }

  private alreadyDone() {
    return fail(
      "ONBOARDING_ALREADY_COMPLETED",
      "Arnold ist für dieses Konto bereits eingerichtet. Die Einrichtung läuft nur einmal; Angaben, Trainingsplan und Übungen lassen sich jederzeit im Chat ändern.",
    );
  }

  /**
   * What "open Arnold's setup" shows for this caller.
   *
   * The account's open setup, or a new one, with the secret the app needs.
   * A completed setup is shown as completed — read-only, no secret — so the
   * app can send the user on to the dashboard instead of starting over.
   */
  async openOnboarding(context?: unknown): Promise<{
    state: OnboardingState;
    resumed: boolean;
  }> {
    const principal = await this.establish(context);
    const latest = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    if (this.options.access.perOwner) {
      if (latest?.session.status === "COMPLETED")
        return { state: await this.project(latest), resumed: true };
      // Set up, but the completed session was already deleted (B15).
      if (await this.accountSetUp()) throw this.alreadyDone();
    }
    // Opening is a read: a card opened earlier, in this chat or another,
    // shows the same setup.
    if (
      latest &&
      latest.session.status !== "COMPLETED" &&
      this.resumable(latest)
    )
      return { state: await this.project(latest), resumed: true };
    try {
      return await this.begin({ request_id: `show-${this.newId()}` }, context);
    } catch (error) {
      throw this.normalize(error);
    }
  }

  /**
   * Whether this caller still has to go through the onboarding before the
   * tracker opens. Only a verified account can be "not set up yet"; anonymous
   * and fixture deployments have their data already and answer false.
   *
   * Fails closed: if the account cannot be established, the answer is "set up
   * first", never a tracker for an unknown caller. A confirmed setup is
   * finished on the way only for a caller who may (`mayFinish`): a token that
   * only reads, and the watch, never activate a plan.
   */
  async setupRequired(context?: unknown): Promise<boolean> {
    if (!this.options.access.perOwner) return false;
    try {
      if (this.options.setupComplete)
        return !(await this.options.setupComplete());
      const principal = await this.establish(context);
      const latest = await this.options.repository.findLatestByOwner(
        principal.subject,
      );
      if (!latest) return true;
      const complete =
        latest.session.status === "COMPLETED" ||
        (await this.finishConfirmed(latest, context));
      if (complete) this.settled.add(principal.subject);
      return !complete;
    } catch {
      return true;
    }
  }

  /**
   * True when only the finish is missing: the plan is confirmed, but this
   * caller could not finish the setup. Decides the wording, never access.
   */
  async setupAwaitsFinish(context?: unknown): Promise<boolean> {
    if (!this.options.access.perOwner) return false;
    try {
      const { subject } = await this.establish(context);
      const latest = await this.options.repository.findLatestByOwner(subject);
      return latest !== undefined && awaitsFinish(latest.session);
    } catch {
      return false;
    }
  }

  /** Owners whose setup is known to be completed; that never changes back. */
  private readonly settled = new Set<string>();

  /**
   * Finishes a confirmed setup before a tool that is open during the setup
   * shows or changes the plan. It decides nothing about access and never
   * fails; a completed setup is looked up once per process.
   */
  async settleConfirmedSetup(context?: unknown): Promise<void> {
    if (!this.options.access.perOwner) return;
    try {
      const { subject } = await this.establish(context);
      if (this.settled.has(subject)) return;
      await this.setupRequired(context);
    } catch {
      // The tool itself refuses a caller who cannot be established.
    }
  }

  /**
   * A confirmed plan makes Arnold usable; the watch step after it is an offer.
   * Whoever leaves the card there and asks for the training gets the setup
   * finished on the way, with all checks of `finishSetup`. True once the
   * setup is completed; a plan that is not (or no longer) confirmed stays
   * where it is.
   */
  private async finishConfirmed(
    record: OnboardingRecord,
    context: unknown,
  ): Promise<boolean> {
    const confirmed = record.session.confirmed_plan_reference;
    if (!confirmed || !awaitsFinish(record.session)) return false;
    if (!this.options.access.mayFinish(context)) return false;
    const request = {
      request_id: `setup-open-${confirmed.plan_version_id}-${confirmed.row_revision}`,
    };
    const first = await this.finishSetup(request, context);
    // Another call may have finished it, or only the hand-over of the run or
    // mobility answers failed: a second finish settles both.
    const done = first.ok ? first : await this.finishSetup(request, context);
    if (done.ok) return true;
    const now = await this.options.repository.findLatestByOwner(
      record.owner_subject,
    );
    return now?.session.status === "COMPLETED";
  }

  private async establish(context: unknown): Promise<OnboardingPrincipal> {
    try {
      return await this.options.access.establish(context);
    } catch (error) {
      if (error instanceof OnboardingAccessError)
        throw fail(error.code, error.message);
      throw fail("AUTH_REQUIRED", "Einrichtung ist nicht autorisiert.");
    }
  }

  /** The current state. A read: it never moves a status. */
  /**
   * The plan card after the setup (app only): the active plan, or the newest
   * draft, with Arnold's figures and the saved answers it was built from.
   * Without a stored setup the figures carry no range (experience unknown).
   */
  /** The signed-in user's own setup record, null without one. */
  private async ownRecord(context?: unknown) {
    const principal = await this.establish(context);
    const record = await this.options.repository.findLatestByOwner(
      principal.subject,
    );
    if (record)
      try {
        await this.options.access.authorize(record, context);
      } catch (error) {
        if (error instanceof OnboardingAccessError)
          throw fail(error.code, error.message);
        throw fail("PERMISSION_DENIED", "Zugriff verweigert.");
      }
    return record;
  }

  async planCard(raw: unknown, context?: unknown): Promise<PlanCard> {
    const input = PlanCardInputSchema.parse(raw);
    const record = await this.ownRecord(context);
    const profile = record?.session.profile ?? null;
    const empty = {
      plan: null,
      plan_insights: null,
      load_estimates: [],
      profile,
    };
    if (!this.options.plans && !input.plan_version_id)
      return PlanCardSchema.parse(empty);
    let plan: TrainingPlanVersion;
    try {
      const selected = await this.options.plans?.getPlan(input, context);
      if (!selected)
        throw fail("PLAN_NOT_FOUND", "Dieser Plan ist nicht abrufbar.");
      plan = selected.plan;
    } catch {
      if (input.plan_version_id)
        throw fail("PLAN_NOT_FOUND", "Dieser Plan ist nicht abrufbar.");
      // No plan yet is an answer the card shows, not an error.
      return PlanCardSchema.parse(empty);
    }
    const catalog = await this.readCatalog();
    return PlanCardSchema.parse({
      plan,
      plan_insights: await this.insightsFor(plan, profile, async () => catalog),
      load_estimates: profile ? loadEstimates(plan, profile, catalog) : [],
      profile,
    });
  }

  /**
   * What the plan's cards offer to swap or add (OBP-005): for a swap up to
   * six similar catalog exercises, and in both cases every exercise the user
   * may pick: one that fits where this session takes place, is not in it, not
   * avoided and not too much for a spared area. A read.
   */
  async exerciseAlternatives(
    raw: unknown,
    context?: unknown,
  ): Promise<ExerciseAlternatives> {
    const input = ExerciseAlternativesInputSchema.parse(raw);
    // The dashboard's plan screen also serves an account without a setup
    // (own, imported or older plan): then there is no record to read.
    const record = input.plan_version_id
      ? await this.ownRecord(context)
      : (await this.open(context)).record;
    const draft = record?.session.plan_draft_reference;
    let plan: TrainingPlanVersion | null = null;
    if (input.plan_version_id) {
      // The dashboard's plan screen: a version of the user's own plans (the
      // plan service reads only the signed-in user's data).
      try {
        plan =
          (
            await this.options.plans?.getPlan(
              { plan_version_id: input.plan_version_id },
              context,
            )
          )?.plan ?? null;
      } catch {
        plan = null;
      }
      if (!plan)
        throw fail("PLAN_NOT_FOUND", "Dieser Plan ist nicht abrufbar.");
    } else {
      plan = draft && record ? (await this.referencedPlan(record)).plan : null;
      if (!draft || !plan || plan.plan_version_id !== draft.plan_version_id)
        throw fail(
          "PLAN_PROPOSAL_REQUIRED",
          "Für diese Einrichtung liegt kein Planentwurf vor.",
        );
    }
    const session = plan.sessions.find((s) =>
      input.session_id
        ? s.session_id === input.session_id
        : s.exercises.some(
            (e) =>
              e.plan_item_id === input.plan_item_id && e.status === "active",
          ),
    );
    if (!session)
      throw fail(
        "VALIDATION_ERROR",
        input.session_id
          ? "Diese Einheit gehört nicht zum Plan."
          : "Diese Übung gehört nicht zum Planentwurf der Einrichtung.",
      );
    const item = session.exercises.find(
      (e) => e.plan_item_id === input.plan_item_id,
    );
    const dataset = await this.options.read();
    const row = item
      ? dataset.planItems.find(
          (i) =>
            i.plan_item_id === item.plan_item_id &&
            i.plan_version_id === plan.plan_version_id,
        )
      : null;
    if (item && !row)
      throw fail("PLAN_NOT_FOUND", "Dieser Plan ist nicht abrufbar.");
    // The plan's own profile says where and with what it was built. A plan
    // without one takes the setup's equipment; without a setup nothing is
    // known, so nothing is left out for it.
    const training = record?.session.profile.training;
    const planned =
      dataset.plans.find((p) => p.plan_version_id === plan.plan_version_id)
        ?.week_scaffold?.kind === "planned";
    // Without a setup nothing is known about place and equipment: no filter.
    const possible = record
      ? await this.possibleFor(record, plan, session)
      : null;
    const spared = record
      ? await this.protectedNow(record.session.profile)
      : [];
    const pullUps = training?.known_pull_up;
    // A pull-up the user's own maximum cannot carry (N6).
    const tooHard = [...FREE_PULL_UPS].filter((exercise_id) =>
      pullUpTooHard(
        { ...item, exercise_id },
        pullUps,
        false,
        shownPullUps(dataset),
      ),
    );
    return ExerciseAlternativesSchema.parse({
      ...(item ? { plan_item_id: item.plan_item_id } : {}),
      alternatives: row
        ? planAlternatives(dataset, row, {
            limit: MAX_ALTERNATIVES,
            exclude: [
              ...(training?.avoided_exercise_ids ?? []),
              ...harderThanAvoided(
                training?.avoided_exercise_ids ?? [],
                experienceOf(training?.strength_background) ??
                  training?.experience ??
                  null,
              ),
              ...tooHard,
            ],
            pullUpsKnown: pullUps != null,
            // Too much load for an area the user protects now: the plan could
            // not be confirmed with it.
            ...(record ? { spared } : {}),
            ...(possible && !planned
              ? {
                  possible: (e: { exercise_id: string }) =>
                    possible.has(e.exercise_id) ||
                    starterExercise(e.exercise_id) === undefined,
                }
              : {}),
          }).map((e) => ({
            exercise_id: e.exercise_id,
            name_de: e.name_de,
            equipment_label:
              starterExercise(e.exercise_id)?.equipment_label ?? e.equipment,
          }))
        : [],
      offered: offeredOf(
        new Set([
          ...session.exercises
            .filter((e) => e.status === "active")
            .map((e) => e.exercise_id),
          ...(training?.avoided_exercise_ids ?? []),
          ...highLoadIds(spared),
          ...tooHard,
          // Not possible where this session takes place.
          ...(possible
            ? STARTER_EXERCISES.filter((e) => !possible.has(e.exercise_id)).map(
                (e) => e.exercise_id,
              )
            : []),
        ]),
        // Jumps and fast lifts are dosed differently: they are swapped for
        // each other, never added with strength sets and repetitions.
        ((item && starterExercise(item.exercise_id)?.kind) ?? "strength") !==
          "strength",
        await this.readCatalog(),
      ),
    });
  }

  /**
   * The exercises that can be done where this session takes place: with a
   * planned week the place the check measures it by (mixed places: the day's
   * place, else the smallest common set), else the setup's own filter.
   */
  private async possibleFor(
    record: OnboardingRecord,
    plan: TrainingPlanVersion,
    session: TrainingPlanVersion["sessions"][number],
  ): Promise<ReadonlySet<string>> {
    const row = (await this.options.read()).plans.find(
      (p) => p.plan_version_id === plan.plan_version_id,
    );
    const scaffold = asStored(row?.week_scaffold ?? null);
    const training = record.session.profile.training;
    if (scaffold?.kind !== "planned")
      return new Set(
        exercisesFor(training.environment, training.equipment ?? []).map(
          (e) => e.exercise_id,
        ),
      );
    const checked = scaffold.profile;
    const place = placeOfWeekday(
      checked,
      (session.preferred_weekday ?? null) as IsoWeekday | null,
    );
    return new Set(
      STARTER_EXERCISES.filter((e) => equipmentOk(e, place, checked)).map(
        (e) => e.exercise_id,
      ),
    );
  }

  /**
   * The areas the user protects today, fixed and temporary. A temporary one
   * counts by the local day of the account's zone; unreadable data throws.
   */
  private async protectedNow(profile: OnboardingProfile) {
    if (!profile.person.protect_areas_temp?.length)
      return profile.person.protect_areas ?? [];
    return sparedAreasOn(profile.person, this.dayOf(await this.options.read()));
  }

  private dayOf(dataset: ArnoldDataset) {
    return localDay(this.clock().toISOString(), checkTimezone(dataset));
  }

  /**
   * The areas the caller spares today, for readers that hold the data already
   * (the watch). Null without a setup: then nothing is known.
   */
  async sparedToday(
    dataset: ArnoldDataset,
    context?: unknown,
  ): Promise<BodyArea[] | null> {
    const person = (await this.ownRecord(context))?.session.profile.person;
    return person ? sparedAreasOn(person, this.dayOf(dataset)) : null;
  }

  /** From day 8 of a temporary area on: the advice to have it checked. */
  async spareNotes(
    dataset: ArnoldDataset,
    context?: unknown,
  ): Promise<string[]> {
    const person = (await this.ownRecord(context))?.session.profile.person;
    return sparedNotesOf(person, this.dayOf(dataset));
  }

  /**
   * What the active plan, and every adjustment for a while that runs or is to
   * come, means for the areas spared today. Only after the setup: before it
   * the plan is built around them. Nothing changes by itself.
   */
  private async sparedAreas(
    profile: OnboardingProfile,
  ): Promise<OnboardingState["spared_areas"]> {
    const { protect_areas = [], protect_areas_temp = [] } = profile.person;
    if (!protect_areas.length && !protect_areas_temp.length) return undefined;
    const dataset = await this.options.read();
    const today = this.dayOf(dataset);
    const areas = sparedAreasOn(profile.person, today);
    if (!areas.length) return undefined;
    const active = dataset.plans.find((p) => p.status === "active");
    const idsOf = (version: string | undefined) =>
      dataset.planItems
        .filter((i) => i.plan_version_id === version && i.status === "active")
        .map((i) => i.exercise_id);
    const loadsOf = (ids: readonly string[]) => {
      const { high, unknown } = sparedAreaLoads(ids, dataset.exercises, areas);
      return {
        high_load: high.map(({ exercise_id, name_de, areas }) => ({
          exercise_id,
          name_de,
          areas,
        })),
        unknown: unknown.map((e) => e.name_de),
      };
    };
    const planned = idsOf(active?.plan_version_id);
    const now = this.clock();
    const adjustments = currentAdjustments(dataset, now)
      .map((a) => ({
        start_date_local: a.start_date_local,
        end_date_local: a.end_date_local,
        running: appliesAt(a, now),
        // What the active plan has as well is said there.
        ...loadsOf(
          idsOf(a.plan_version_id).filter((id) => !planned.includes(id)),
        ),
      }))
      .filter((a) => a.high_load.length || a.unknown.length);
    return {
      areas,
      ...loadsOf(planned),
      ...(adjustments.length ? { adjustments } : {}),
      notes: sparedNotesOf(profile.person, today),
    };
  }

  async getOnboardingState(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingState> {
    OnboardingToolInputs.get_onboarding_state.parse(raw);
    const { record } = await this.open(context);
    return this.project(record);
  }

  /** Alias for a resumed read, so chat and UI use one spelling. */
  resumeOnboarding(raw: unknown, context?: unknown) {
    return this.getOnboardingState(raw, context);
  }

  /**
   * Saves answers, moves between steps, or both.
   *
   * A patch merges: an absent key leaves its answer alone, which is what makes
   * "eigentlich lieber nur dreimal" a one-field update from chat rather than a
   * re-submission of the whole profile.
   */
  async updateProfile(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run(
      "update_onboarding_profile",
      raw,
      context,
      async (input, catalog) => {
        const { record, principal } = await this.open(
          context,
          input.request_id,
        );
        // A lost acknowledgement must replay the original operation even though
        // that operation has already advanced the revision.
        const patch = input.profile;
        const finished = record.session.status === "COMPLETED";
        if (input.restore_previous)
          return this.restorePreviousAnswers(record, principal, input, context);
        if (this.replay(record, input.request_id)) {
          // The answers were stored, the profiles may not have been.
          if (finished)
            await this.applyChangedAnswers(
              record,
              patch,
              input.request_id,
              context,
            );
          return {
            state: await this.project(record),
            replayed: true,
          };
        }
        this.assertRevision(record, input.expected_revision);

        const before = record.session.profile;
        // The acknowledgement is not a stored answer of the profile: the
        // server sets the time and keeps it in its own table (D-170).
        const acknowledging = patch?.person?.health_notice;

        if (acknowledging === null)
          throw fail(
            "VALIDATION_ERROR",
            "Eine Bestätigung des Gesundheitshinweises lässt sich nicht zurücknehmen. Es wurde nichts gespeichert.",
          );
        if (
          acknowledging &&
          acknowledging.text_version !== HEALTH_NOTICE_TEXT_VERSION
        )
          throw fail(
            "HEALTH_NOTICE_REQUIRED",
            `Der Gesundheitshinweis gilt in der Fassung ${HEALTH_NOTICE_TEXT_VERSION}. Diese Fassung muss bestätigt werden. Es wurde nichts gespeichert.`,
            ["person.health_notice: Textversion nicht aktuell"],
          );
        const { health_notice: _acknowledged, ...personAnswers } =
          patch?.person ?? {};
        const mergeable = patch
          ? {
              ...patch,
              ...(patch.person ? { person: personAnswers } : {}),
            }
          : undefined;
        const merged = mergeable ? mergeProfile(before, mergeable) : undefined;
        const alreadyConfirmed =
          before.person.health_notice?.text_version ===
          HEALTH_NOTICE_TEXT_VERSION;
        // The first confirmation of a version keeps its time; a repeat
        // writes nothing.
        const notice: HealthNoticeRow | undefined =
          acknowledging && !alreadyConfirmed
            ? {
                text_version: HEALTH_NOTICE_TEXT_VERSION,
                acknowledged_at_utc: this.now(),
                adult_confirmed: true,
              }
            : undefined;
        // An earlier confirmation of the current text (another setup) counts.
        const earlier =
          !acknowledging && !alreadyConfirmed
            ? await this.earlierNotice(principal.subject)
            : undefined;
        const profile: OnboardingProfile = merged
          ? {
              ...merged,
              person: {
                ...merged.person,
                ...(notice
                  ? { health_notice: notice }
                  : earlier
                    ? { health_notice: earlier }
                    : {}),
              },
              revision: before.revision + 1,
              updated_at_utc: this.now(),
            }
          : before;
        // Planner v2 plans only for adults; the answer is not stored then.
        this.assertAdult(profile);
        // Refused as a whole, never dropped in silence. Answers stored before
        // the consent existed stay; new ones need it.
        if (
          !this.bodyDataAllowedFor(before) &&
          (statesBodyData(patch?.person) ||
            patch?.training?.added_goals?.some((g) => g.kind === "body_weight"))
        )
          throw fail(
            "BODY_CONSENT_REQUIRED",
            `${BODY_CONSENT_REQUIRED_DE} Es wurde nichts gespeichert.`,
          );
        if (patch?.training?.added_goals?.length)
          await this.assertGoalsPossible(
            patch.training.added_goals,
            finished,
            catalog,
          );

        // Only field names and enum or numeric training answers reach the audit
        // trail. Person data and free text are personal and are recorded as
        // "changed", never quoted into a log line.
        const fields: Record<string, { before: unknown; after: unknown }> = {};
        if (patch?.path !== undefined)
          fields.path = { before: before.path, after: profile.path };
        for (const key of Object.keys(patch?.person ?? {}))
          fields[`person.${key}`] = { before: "…", after: "…" };
        for (const key of Object.keys(
          patch?.training ?? {},
        ) as (keyof typeof profile.training)[])
          fields[`training.${key}`] =
            key === "notes"
              ? { before: "…", after: "…" }
              : {
                  before: before.training[key] ?? null,
                  after: profile.training[key] ?? null,
                };
        if (input.step && !patch)
          fields.current_step = {
            before: record.session.current_step,
            after: input.step,
          };

        // A finished setup may keep a gap of older answers, never get one.
        const gaps = new Set(finished ? missingRequiredFields(before) : []);
        const complete = missingRequiredFields(profile).every((field) =>
          gaps.has(field),
        );
        if (finished && patch && !complete)
          throw fail(
            "PROFILE_INCOMPLETE",
            `${dayBudgetProblem(profile.training) ?? "Mit dieser Änderung fehlen Pflichtangaben."} Es wurde nichts gespeichert.`,
            missingRequiredFields(profile),
          );
        // A step-only call is navigation; the machine decides whether moving back
        // is allowed from here. A patch is a save, which may complete the profile
        // and, by choosing a path, decides the next screen.
        const event: OnboardingEvent = patch
          ? {
              type: "SAVE_PROFILE",
              profile_complete: complete,
              path: profile.path,
            }
          : { type: "GO_BACK", step: input.step! };
        const previous =
          finished && patch && trainingHash(before) !== trainingHash(profile)
            ? await this.answersOfActivePlan(record)
            : record.previous_answers;

        const stored = await this.commit(record, event, {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_PROFILE_UPDATED",
          // A save without a step moves the recorded position to the first
          // question still open; an explicit step (the wizard's) wins.
          step:
            input.step ??
            (patch && !complete ? firstOpenStep(profile) : undefined),
          fields,
          healthNotice: notice,
          mutate: (next) => ({
            ...next,
            ...(previous ? { previous_answers: previous } : {}),
            session: { ...next.session, profile },
          }),
        });
        if (finished)
          await this.applyChangedAnswers(
            stored,
            patch,
            input.request_id,
            context,
          );
        return { state: await this.project(stored) };
      },
    );
  }

  /**
   * Refuses a goal that could not be created at the finish, while the user is
   * still there to correct it. After the setup goals have their own tool.
   */
  private async assertGoalsPossible(
    goals: readonly AddedGoal[],
    finished: boolean,
    catalog: Catalog,
  ) {
    if (finished)
      throw fail(
        "VALIDATION_ERROR",
        "Die Einrichtung ist abgeschlossen: Ziele jetzt mit create_training_goal anlegen. Es wurde nichts gespeichert.",
      );
    const exercises = await catalog();
    for (const goal of goals) {
      if (goal.exercise_id === undefined) continue;
      const exercise = exercises.find(
        (e) => e.exercise_id === goal.exercise_id && e.status === "active",
      );
      if (!exercise)
        throw fail(
          "VALIDATION_ERROR",
          "Die Übung zu diesem Ziel gibt es nicht. Die exercise_id mit find_exercises suchen. Es wurde nichts gespeichert.",
          [`exercise_id=${goal.exercise_id}`],
        );
      if (
        goal.kind === "exercise_load" &&
        (exercise.default_load_basis === "bodyweight_only" ||
          exercise.default_load_basis === "assistance")
      )
        throw fail(
          "VALIDATION_ERROR",
          "Für eine Übung mit Körpergewicht oder Unterstützung ein Wiederholungsziel (exercise_reps) setzen. Es wurde nichts gespeichert.",
        );
    }
  }

  private async activePlanVersionId(): Promise<string | null> {
    return (
      (await this.options.plans?.list({ statuses: ["active"] }))
        ?.active_plan_version_id ?? null
    );
  }

  /**
   * What to keep before a finished setup changes: the answers of the active
   * plan. Several changes in a row keep the first state; once another plan
   * is active, the answers from before this change are the ones to keep.
   */
  private async answersOfActivePlan(
    record: OnboardingRecord,
  ): Promise<OnboardingRecord["previous_answers"]> {
    const active = await this.activePlanVersionId();
    const kept = record.previous_answers;
    return kept && kept.active_plan_version_id === active
      ? kept
      : { active_plan_version_id: active, profile: record.session.profile };
  }

  /** True while the kept answers still belong to the active plan. */
  private async answersRestorable(record: OnboardingRecord) {
    const kept = record.previous_answers;
    return (
      record.session.status === "COMPLETED" &&
      kept !== undefined &&
      trainingHash(kept.profile) !== trainingHash(record.session.profile) &&
      kept.active_plan_version_id === (await this.activePlanVersionId())
    );
  }

  /**
   * Takes the training answers of a finished setup back to those the active
   * plan was built from, the run and mobility profile included as far as they
   * still hold what the changed answers wrote. The person stays as it is.
   *
   * The profiles come first: an interrupted attempt leaves the offer open,
   * and repeating it finds them done.
   */
  private async restorePreviousAnswers(
    record: OnboardingRecord,
    principal: OnboardingPrincipal,
    input: { request_id: string; expected_revision?: number },
    context: unknown,
  ) {
    if (this.replay(record, input.request_id))
      return { state: await this.project(record), replayed: true };
    this.assertRevision(record, input.expected_revision);
    const kept = record.previous_answers;
    if (!kept || !(await this.answersRestorable(record)))
      throw fail(
        "VALIDATION_ERROR",
        "Es gibt keine früheren Angaben, die zu deinem aktiven Plan gehören. Es wurde nichts geändert.",
      );
    const before = record.session.profile;
    const {
      goal_opt_out: _goals,
      added_goals: _added,
      skipped_questions: _skipped,
      ...training
    } = kept.profile.training;
    const { goal_opt_out, added_goals, skipped_questions } = before.training;
    const profile: OnboardingProfile = {
      path: kept.profile.path,
      person: before.person,
      training: {
        ...training,
        ...(goal_opt_out ? { goal_opt_out } : {}),
        ...(added_goals ? { added_goals } : {}),
        ...(skipped_questions ? { skipped_questions } : {}),
      },
      revision: before.revision + 1,
      updated_at_utc: this.now(),
    };
    try {
      if (!this.options.restoreProfiles)
        throw new Error("no run and mobility service");
      await this.options.restoreProfiles(
        before.training,
        profile.training,
        context,
      );
    } catch (error) {
      logServerError("setup: profiles not restored", error);
      throw new OnboardingError(
        "PLAN_WRITE_UNAVAILABLE",
        "Deine Angaben konnten noch nicht zurückgesetzt werden. Bitte gleich noch einmal versuchen.",
        true,
      );
    }
    const stored = await this.commit(
      record,
      {
        type: "SAVE_PROFILE",
        profile_complete: isProfileComplete(profile),
        path: profile.path,
      },
      {
        principal,
        operationId: input.request_id,
        auditEvent: "ONBOARDING_PROFILE_UPDATED",
        reason: "Geänderte Angaben zurückgesetzt.",
        mutate: ({ previous_answers: _done, ...next }) => ({
          ...next,
          session: { ...next.session, profile },
        }),
      },
    );
    return { state: await this.project(stored) };
  }

  /**
   * Changed answers of a finished setup (owner, 22.12.2026) also reach the
   * run and mobility profiles the finish once wrote, as far as they were
   * changed. The active plan stays as it is: a new draft comes from
   * `create_training_plan` and waits for the user's confirmation.
   */
  private async applyChangedAnswers(
    record: OnboardingRecord,
    patch: OnboardingProfilePatch | undefined,
    requestId: string,
    context: unknown,
  ) {
    const training = patch?.training;
    if (!training) return;
    // Running switched on writes the whole answer.
    const run = training.modules
      ? undefined
      : Object.keys(training.run ?? {}).filter(
          (key) => training.run?.[key as "goal"] !== undefined,
        );
    if (training.modules?.running || run?.length)
      await this.applyRunProfile(record.session, context, run);
    if (
      training.modules ||
      training.mobility !== undefined ||
      training.mobility_focus !== undefined ||
      training.mobility_placement !== undefined ||
      training.morning_minutes !== undefined
    )
      // The write is named after this change: an answer changed back is a
      // write of its own, a repeated request is not.
      await this.applyMobilityProfile(
        record.session,
        context,
        `-r${record.applied[requestId]}`,
      );
  }

  /** The structured brief ChatGPT builds a proposal from. */
  async getBrief(raw: unknown, context?: unknown) {
    OnboardingToolInputs.get_onboarding_brief.parse(raw);
    const { record } = await this.open(context);
    if (isExpired(record.session, this.clock()))
      throw fail(
        "SESSION_EXPIRED",
        "Diese Einrichtungssitzung ist abgelaufen. Starte die Einrichtung neu.",
      );
    const profile = record.session.profile;
    // Names what is missing by its own code; without a path nothing is.
    this.assertPlannerReady(profile);
    if (!isProfileComplete(profile))
      throw fail(
        "PROFILE_INCOMPLETE",
        "Für einen Planvorschlag fehlen noch Pflichtangaben.",
        validateProfile(profile).errors.map(
          (issue) => `${issue.code}: ${issue.message}`,
        ),
      );
    this.assertRunReady(profile);
    const brief = await this.briefV2(profile, context);
    await this.markBriefRead(record, brief.week_plan?.inputs_hash);
    return brief;
  }

  /**
   * The brief of route v2 (W4-02): the week with places and candidates from
   * the planner. One read of the data serves catalog, time zone and the
   * planner profile. Fails closed: data that cannot be read, a planner
   * profile that cannot be built or a planner that throws end the
   * call.
   */
  private async briefV2(profile: OnboardingProfile, context: unknown) {
    const { dataset, planner } = await this.plannerInputs(profile, context);
    try {
      return buildBriefV2({ profile, dataset, planner, now: this.clock() });
    } catch (error) {
      if (error instanceof BriefInputMissingError)
        throw fail(
          "PROFILE_INCOMPLETE",
          "Für einen Planvorschlag fehlen noch Pflichtangaben.",
          error.missing.map((field) => `missing_required_input: ${field}`),
        );
      throw plannerFailed();
    }
  }

  /**
   * One read of the caller's data and the planner profile of these answers,
   * through the supplier the plan service uses (W4-02, W4-03). Fails closed:
   * unreadable data is STORAGE_UNAVAILABLE (retryable), a supplier that
   * throws or answers nothing is PLANNER_FAILED; there is no fallback to v1.
   * An own plan has no planner profile (`ok: false`, nothing missing).
   */
  private async plannerInputs(
    profile: OnboardingProfile,
    context: unknown,
  ): Promise<{ dataset: ArnoldDataset; planner: PlannerProfileResult }> {
    let dataset: ArnoldDataset;
    try {
      dataset = await this.options.read();
    } catch {
      throw new OnboardingError(
        "STORAGE_UNAVAILABLE",
        "Die Trainingsdaten sind gerade nicht lesbar. Bitte gleich noch einmal versuchen.",
        true,
      );
    }
    let planner: PlannerProfileResult | null = { ok: false, missing: [] };
    if (profile.path === "arnold_plan") {
      try {
        // The same supplier the plan service uses, on the data read above.
        planner = await createPlannerProfileSource({
          repository: this.options.repository,
          access: this.options.access,
          read: async () => dataset,
          clock: this.options.clock,
        }).profileFor(context);
      } catch (error) {
        if (error instanceof OnboardingError) throw error;
        if (error instanceof OnboardingAccessError)
          throw fail(error.code, error.message);
        throw plannerFailed();
      }
      if (planner === null) throw plannerFailed();
    }
    return { dataset, planner };
  }

  /**
   * Notes that the model has started on the requested plan. The revision stays,
   * so the model's next write is not turned into a conflict. Best effort: a
   * progress hint must never fail the brief. Planner v2 (W4-03) also notes
   * the brief's `inputs_hash` in any step, so the proposal can tell answers
   * changed since; a note that is lost only asks for the brief again.
   */
  private async markBriefRead(record: OnboardingRecord, inputsHash?: string) {
    const { revision, status } = record.session;
    const reading =
      status === "WAITING_FOR_PLAN_PROPOSAL" &&
      record.applied[BRIEF_READ] !== revision;
    const hashKey = inputsHash === undefined ? null : briefHashKey(inputsHash);
    const hashing = hashKey !== null && !(hashKey in record.applied);
    if (!reading && !hashing) return;
    try {
      await this.options.repository.updateSession(
        {
          ...record,
          applied: {
            ...record.applied,
            ...(reading ? { [BRIEF_READ]: revision } : {}),
            ...(hashing ? { [hashKey]: Math.max(1, revision) } : {}),
          },
        },
        revision,
      );
    } catch {
      // Another write came first, or nothing can be written here.
    }
  }

  /** Opens the proposal phase. The model then builds a plan from the brief. */
  async requestPlanProposal(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run("request_onboarding_plan", raw, context, async (input) => {
      const { record, principal } = await this.open(context, input.request_id);
      // A lost acknowledgement must replay the original operation even though
      // that operation has already advanced the revision.
      if (this.replay(record, input.request_id))
        return {
          state: await this.project(record),
          replayed: true,
        };
      this.assertRevision(record, input.expected_revision, input.request_id);
      this.assertRunReady(record.session.profile);
      const stored = await this.commit(
        record,
        { type: "REQUEST_PLAN" },
        {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_PLAN_REQUESTED",
        },
      );
      return { state: await this.project(stored) };
    });
  }

  /** Builds the default draft for the current answers without a model brief. */
  async buildPlanProposal(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run(
      "build_onboarding_plan",
      raw,
      context,
      async (input, catalog) => {
        const { record, principal } = await this.open(
          context,
          input.request_id,
        );
        if (this.replay(record, input.request_id)) {
          await this.archiveReplacedProposals(record, context);
          return { state: await this.project(record, catalog), replayed: true };
        }
        this.assertRevision(record, input.expected_revision, input.request_id);
        const { profile, plan_draft_reference, status } = record.session;
        if (!canBuildOnboardingPlanDirectly(profile))
          throw fail(
            "VALIDATION_ERROR",
            "Für diese Angaben brauchst du den Planvorschlag im Gespräch.",
          );
        if (!this.options.plans)
          throw fail(
            "PLAN_WRITE_UNAVAILABLE",
            "In dieser Umgebung kann kein Planentwurf gespeichert werden.",
          );
        // Kevin 09.12.2026: never more training days than the days in
        // total; the same words as the card (dayBudgetOf). Fails closed.
        const dayProblem = dayBudgetProblem(profile.training);
        if (dayProblem !== null)
          throw fail("VALIDATION_ERROR", dayProblem, [DAY_BUDGET_DETAIL]);
        if (!isProfileComplete(profile))
          throw fail(
            "PROFILE_INCOMPLETE",
            "Für den Planvorschlag fehlen noch Angaben. Ergänze sie in der Karte.",
          );
        this.assertRunReady(profile);
        if (
          !input.rebuild &&
          status === "REVIEWING_PLAN" &&
          plan_draft_reference?.answers_hash === answersHash(profile)
        ) {
          const state = await this.project(record, catalog);
          if (state.plan) return { state, replayed: true };
        }
        return this.proposeFromPicks(
          {
            request_id: input.request_id,
            name: "Dein Trainingsplan",
            origin: "ai_proposal",
            sessions: [],
          },
          record,
          principal,
          catalog,
          context,
          true,
        );
      },
    );
  }

  /**
   * Takes a structured plan proposal and stores it as an editable draft.
   *
   * The proposal is handed to `TrainingPlanService.createTrainingPlan` with
   * `origin: "ai_proposal"`, which validates every exercise id, every rep range
   * and every target against the Arnold data contract and stores a *draft*.
   * There is no code path from here to an activated plan: that is the point of
   * §12, and it is why this method cannot activate anything even by mistake.
   */
  async submitPlanProposal(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run(
      "submit_onboarding_plan_proposal",
      raw,
      context,
      async (input, catalog) => {
        const v2Fields =
          input.picks !== undefined || input.overrides !== undefined;
        const { record, principal } = await this.open(
          context,
          input.request_id,
        );
        // A lost acknowledgement must replay the original operation even though
        // that operation has already advanced the revision.
        if (this.replay(record, input.request_id)) {
          await this.archiveReplacedProposals(record, context);
          return {
            state: await this.project(record, catalog),
            replayed: true,
          };
        }
        this.assertRevision(record, input.expected_revision, input.request_id);
        if (this.sentTwice(record, input.origin))
          return {
            state: await this.project(record, catalog),
            replayed: true,
          };
        if (!this.options.plans)
          throw fail(
            "PLAN_WRITE_UNAVAILABLE",
            "In dieser Umgebung kann kein Planentwurf gespeichert werden.",
          );
        if (isExpired(record.session, this.clock()))
          throw fail(
            "SESSION_EXPIRED",
            "Diese Einrichtungssitzung ist abgelaufen. Starte die Einrichtung neu.",
          );
        if (!isProfileComplete(record.session.profile))
          throw fail(
            "PROFILE_INCOMPLETE",
            "Ein Planvorschlag setzt vollständige Pflichtangaben voraus.",
          );
        this.assertRunReady(record.session.profile);

        // Planner v2 (W4-03): an Arnold plan is built by the server from the
        // week scaffold and the picks, checked before anything is stored.
        if (record.session.profile.path === "arnold_plan")
          return this.proposeFromPicks(
            input,
            record,
            principal,
            catalog,
            context,
          );
        if (v2Fields)
          throw fail(
            "VALIDATION_ERROR",
            "Ein eigener Plan hat kein Wochengerüst: ohne picks und overrides übergeben. Es wurde nichts gespeichert.",
          );

        // Does the proposal answer what the user asked for? Structural validity
        // is the plan service's job and is checked right after.
        const fit = validateProposalAgainstProfile(
          record.session.profile,
          input.sessions,
        );
        if (!fit.valid)
          throw fail(
            "PLAN_PROPOSAL_INVALID",
            fit.errors[0].message,
            fit.errors.map((issue) => `${issue.code}: ${issue.message}`),
          );

        const current = await this.openProposalPhase(
          record,
          principal,
          input.request_id,
        );

        const training = current.session.profile.training;
        // One plan write per onboarding request id, so a retried submission
        // is replayed by the plan service instead of creating a second draft.
        const response = await this.options.plans.createTrainingPlan(
          {
            request_id: `onb-plan-${input.request_id}`,
            name: input.name,
            origin: input.origin === "manual" ? "manual" : "ai_proposal",
            ...(input.split_key ? { split_key: input.split_key } : {}),
            // Answers kept from a deselected strength part do not count.
            ...(wantsStrength(training) && training.days_per_week !== null
              ? { days_per_week: training.days_per_week }
              : {}),
            ...(wantsStrength(training) && training.primary_goal !== null
              ? { goal_key: training.primary_goal }
              : {}),
            // Weights the chat was not told are Arnold's estimate, so the
            // first training starts with numbers instead of gaps.
            sessions: withStartLoads(
              input.sessions,
              current.session.profile,
              await catalog(),
              () => input.origin === "ai_proposal",
            ),
            ...(input.custom_exercises?.length
              ? { custom_exercises: input.custom_exercises }
              : {}),
            ...(input.explanation ? { explanation: input.explanation } : {}),
          },
          context,
        );
        if (!response.ok || !response.result?.plan)
          throw fail(
            "PLAN_PROPOSAL_INVALID",
            response.error?.message ??
              "Der Planvorschlag konnte nicht gespeichert werden.",
            response.error?.details ?? [],
          );

        const stored = await this.recordProposal(
          record,
          current,
          principal,
          input,
          response.result.plan.version,
        );
        await this.archiveReplacedProposals(stored, context);
        // Own exercises of this proposal are new in the catalog now.
        return {
          state: await this.project(
            stored,
            input.custom_exercises?.length ? this.catalogReader() : catalog,
          ),
        };
      },
    );
  }

  /**
   * "Plan erstellen" and a pasted own plan go straight to a proposal: the
   * proposal phase is opened on the way instead of needing its own call.
   * Done before the plan write, so a refused transition leaves no draft.
   */
  private async openProposalPhase(
    record: OnboardingRecord,
    principal: OnboardingPrincipal,
    requestId: string,
  ): Promise<OnboardingRecord> {
    let current = record;
    if (current.session.status === "PROFILE_READY")
      current = await this.commit(
        current,
        { type: "REQUEST_PLAN" },
        {
          principal,
          operationId: `${requestId}:request`,
          auditEvent: "ONBOARDING_PLAN_REQUESTED",
        },
      );
    if (
      current.session.status !== "WAITING_FOR_PLAN_PROPOSAL" &&
      current.session.status !== "REVIEWING_PLAN"
    )
      throw fail(
        "INVALID_STATE_TRANSITION",
        "In diesem Schritt kann kein neuer Planvorschlag übernommen werden. Für Änderungen am bestätigten Plan zuerst revise_onboarding_plan verwenden.",
      );
    return current;
  }

  /** Points the setup at the stored draft (PLAN_PROPOSED). */
  private recordProposal(
    record: OnboardingRecord,
    current: OnboardingRecord,
    principal: OnboardingPrincipal,
    input: SubmitProposalInput,
    version: TrainingPlanVersion,
    /** Hints of the proposal as built, for the card (`builtInHintKeys`). */
    builtInHints: string[] | null = null,
  ): Promise<OnboardingRecord> {
    return this.commit(
      current,
      { type: "PLAN_PROPOSED" },
      {
        principal,
        operationId: input.request_id,
        auditEvent: "ONBOARDING_PLAN_PROPOSED",
        fields: {
          plan_version_id: {
            before:
              record.session.plan_draft_reference?.plan_version_id ?? null,
            after: version.plan_version_id,
          },
          origin: { before: null, after: input.origin },
        },
        mutate: (next) => ({
          ...next,
          applied: { ...next.applied, [PROPOSED]: next.session.revision },
          session: {
            ...next.session,
            plan_draft_reference: {
              plan_version_id: version.plan_version_id,
              plan_family_id: version.plan_family_id,
              row_revision: version.row_revision,
              name: version.name,
              origin: input.origin,
              session_count: version.session_count,
              exercise_count: version.exercise_count,
              proposed_at_utc: this.now(),
              proposed_by: input.origin === "manual" ? "user" : "chatgpt",
              ...(input.origin === "ai_proposal"
                ? { answers_hash: answersHash(next.session.profile) }
                : {}),
              ...(builtInHints ? { built_in_hints: builtInHints } : {}),
            },
          },
        }),
      },
    );
  }

  /**
   * Discards the setup's own proposals that a later one replaced or that the
   * finished setup left behind: an open draft nobody asked for would stand in
   * the way of every later plan change. Only drafts a setup created count, by
   * the stored receipts (`onb-plan-…`), so also those of a cancelled or
   * expired setup and of a step whose session was never saved; a draft the
   * user made stays. So does an earlier setup's proposal the user worked on
   * since, and anything edited after the finish (`finished`): no proposal
   * took its place. Cleaning up never fails the step it belongs to; the next
   * one tries again.
   */
  private async archiveReplacedProposals(
    record: OnboardingRecord,
    context: unknown,
    finished = false,
  ) {
    const plans = this.options.plans;
    if (!plans) return;
    const began = Date.parse(record.session.created_at_utc);
    const { plan_draft_reference: draft, confirmed_plan_reference: confirmed } =
      record.session;
    const kept = new Set(
      [draft, confirmed].flatMap((ref) => (ref ? [ref.plan_version_id] : [])),
    );
    try {
      const open = await plans.openDraftsOf("onb-plan-", kept, context);
      for (const draft of open) {
        const own = !finished && Date.parse(draft.created_at_utc) >= began;
        if (draft.edited && !own) continue;
        const { plan_version_id, row_revision } = draft;
        const done = await plans.archivePlanDraft(
          {
            request_id: `onb-replaced-${plan_version_id}-${row_revision}`,
            plan_version_id,
            expected_row_revision: row_revision,
            reason: "In der Einrichtung durch einen neuen Vorschlag ersetzt.",
          },
          context,
        );
        if (!done.ok) throw new Error(done.error?.message);
      }
    } catch (error) {
      logServerError("setup: replaced proposal not archived", error);
    }
  }

  /**
   * A later draft replaces what a finished setup left open (accounts set up
   * before the finish cleaned up). Stricter than above, since no step of the
   * setup stands behind it: only what Arnold built from the answers and nobody
   * changed since; nothing while a setup is still open.
   */
  private async archiveLeftovers(created: string, context: unknown) {
    const plans = this.options.plans;
    if (!plans) return;
    try {
      const record = await this.ownRecord(context);
      // The finished session itself is deleted after a while.
      const finished = record
        ? record.session.status === "COMPLETED"
        : await this.accountSetUp();
      if (!finished) return;
      const kept = new Set([
        created,
        ...[
          record?.session.plan_draft_reference,
          record?.session.confirmed_plan_reference,
        ].flatMap((ref) => (ref ? [ref.plan_version_id] : [])),
      ]);
      for (const left of await plans.openDraftsOf("onb-plan-", kept, context)) {
        if (!left.planned || left.edited || left.row_revision !== 1) continue;
        const done = await plans.archivePlanDraft(
          {
            request_id: `onb-leftover-${left.plan_version_id}`,
            plan_version_id: left.plan_version_id,
            expected_row_revision: left.row_revision,
            reason: "Vorschlag der Einrichtung, durch einen neuen ersetzt.",
          },
          context,
        );
        if (!done.ok) throw new Error(done.error?.message);
      }
    } catch (error) {
      logServerError("setup: left over proposal not archived", error);
    }
  }

  /**
   * The proposal of planner v2 (W4-03, Handbuch 4.6 "Schreiben"): the server
   * rebuilds the week scaffold from the answers (`buildStoredScaffold`, as
   * the brief did), finds the brief's `inputs_hash` (else "Brief neu
   * holen"), builds the whole plan from the picks (`buildPlanFromPicks`:
   * every position with its `slot_id`, weekdays, runs and own cardio from the
   * scaffold) and checks it in a dry run (`createFromScaffold` with
   * `dry_run`) before anything is stored. A plan with an open finding is
   * refused with every finding and its fix (`PLAN_PROPOSAL_INVALID`), and no
   * draft and no step of the setup is left behind. Exceptions the user asked
   * for come along with his wording; they lift their finding for the
   * proposal and the confirmation and take effect with the activation in
   * `finish_arnold_setup`. Morning routine and mobility sessions of the
   * scaffold come with the plan, with the exercises Arnold chose (direct
   * build, Kevin 09.12.2026); the model no longer adds them.
   */
  private async proposeFromPicks(
    input: SubmitProposalInput,
    record: OnboardingRecord,
    principal: OnboardingPrincipal,
    catalog: Catalog,
    context: unknown,
    automatic = false,
  ): Promise<{ state: OnboardingState }> {
    const plans = this.options.plans!;
    const profile = record.session.profile;
    if (input.sessions.length || input.custom_exercises?.length)
      throw fail(
        "PLAN_PROPOSAL_INVALID",
        "Ein Arnold-Plan (Weg arnold_plan) wird mit build_onboarding_plan gebaut, einmalig und mit Läufen, Mobility und Morgenroutine; dieses Werkzeug ist nur für den eigenen Plan des Nutzers. Keine sessions und keine custom_exercises senden und nichts nachlegen. Es wurde nichts gespeichert.",
      );
    const { dataset, planner } = await this.plannerInputs(profile, context);
    if (!planner.ok)
      throw fail(
        "PROFILE_INCOMPLETE",
        "Für einen Planvorschlag fehlen noch Pflichtangaben.",
        planner.missing.map((field) => `missing_required_input: ${field}`),
      );
    const exercises = catalogForPlanner(dataset);
    const now = this.clock();
    let scaffold: PlannedScaffold;
    let built: BuiltPlan;
    try {
      const build = buildStoredScaffold({
        profile: planner.profile,
        mode: "onboarding",
        catalog: exercises,
        // Place ids hang on the template only, never on the date (4.6).
        plan_start_local: localDay(now.toISOString(), checkTimezone(dataset)),
        now,
      });
      if (build.status === "needs_input")
        throw fail(
          "PROFILE_INCOMPLETE",
          "Für einen Planvorschlag fehlen noch Pflichtangaben.",
          build.template.missing.map(
            (field) => `missing_required_input: ${field}`,
          ),
        );
      if (build.status === "conflict")
        throw fail(
          "PLAN_PROPOSAL_INVALID",
          automatic
            ? build.template.conflicts.map((c) => c.detail_de).join(" ")
            : `Mit diesen Angaben lässt sich keine Woche nach den Regeln bauen. ${build.template.conflicts.map((c) => c.detail_de).join(" ")} Den Nutzer fragen, was sich ändern soll, mit update_onboarding_profile speichern und den Brief neu holen. Es wurde nichts gespeichert.`,
          build.template.conflicts.flatMap((c) => [c.code, ...c.options_de]),
        );
      if (build.status !== "ok") throw plannerFailed();
      scaffold = build.scaffold;
      built = buildPlanFromPicks(scaffold, input.picks ?? [], exercises);
    } catch (error) {
      if (error instanceof OnboardingError) throw error;
      throw plannerFailed();
    }
    if (!automatic && !(briefHashKey(scaffold.inputs_hash) in record.applied))
      throw fail("PLAN_PROPOSAL_INVALID", STALE_BRIEF);
    const wrongPicks = [
      ...built.unknown_pick_slot_ids.map((id) => `unknown_slot_id: ${id}`),
      ...built.duplicate_pick_slot_ids.map((id) => `duplicate_slot_id: ${id}`),
      ...built.repeated_exercise_slot_ids.map(
        (id) => `repeated_exercise: ${id}`,
      ),
    ];
    if (wrongPicks.length)
      throw fail(
        "PLAN_PROPOSAL_INVALID",
        "Einige picks passen nicht zu den Plätzen der Woche: nur slot_id aus week_plan.sessions verwenden, jeden Platz höchstens einmal, keine Übung doppelt in einer Einheit. Es wurde nichts gespeichert.",
        wrongPicks,
      );

    // Weights the chat was not told are Arnold's estimate;
    // each position keeps its place (`slot_id`).
    const known = await catalog();
    // Repetitions a pick named are the user's wish and stay.
    const named = new Set(
      (input.picks ?? [])
        .filter((pick) => pick.rep_min != null || pick.rep_max != null)
        .map((pick) => pick.slot_id),
    );
    const assemble = (from: BuiltPlan) => {
      const eased = easePullUps(
        from,
        scaffold,
        exercises,
        profile.training.known_pull_up,
        named,
        shownPullUps(dataset),
      );
      const loaded: BuiltPlan = {
        ...eased,
        strength: eased.strength.map((session) => ({
          ...session,
          exercises: withStartLoads(
            [
              {
                session_name: session.session_name,
                exercises: session.exercises,
              } as TrainingSessionInput,
            ],
            profile,
            known,
            (exercise) => !named.has((exercise as BuiltExercise).slot_id ?? ""),
          )[0]!.exercises as BuiltExercise[],
        })),
      };
      return {
        // One plan write per onboarding request id: a retried submission is
        // replayed by the plan service instead of creating a second draft.
        request_id: `onb-plan-${input.request_id}`,
        scaffold,
        built: loaded,
        overrides: input.overrides ?? [],
        origin: input.origin === "manual" ? "manual" : "ai_proposal",
        name: input.name,
        ...(input.explanation ? { explanation: input.explanation } : {}),
        // The days the user moved units to in the proposal it replaces.
        ...(record.session.plan_draft_reference
          ? {
              previous_plan_version_id:
                record.session.plan_draft_reference.plan_version_id,
            }
          : {}),
      } as const;
    };

    // Checked before anything is stored (dry run): nothing to undo.
    const check = (request: ReturnType<typeof assemble>) =>
      plans.createFromScaffold({ ...request, dry_run: true }, context);
    // With the user's own lifts in, as long as that plan passes the check.
    // The automatic build has no picks: the planner's own fill stands in, so a
    // named lift can take the place of one of its choices.
    const picks: readonly { slot_id: string; exercise_id: string }[] =
      automatic && !(input.picks ?? []).length
        ? built.strength.flatMap((session) =>
            session.exercises.flatMap((exercise) =>
              exercise.slot_id
                ? [
                    {
                      slot_id: exercise.slot_id,
                      exercise_id: exercise.exercise_id,
                    },
                  ]
                : [],
            ),
          )
        : (input.picks ?? []);
    const kept = keepNamedLifts(
      scaffold,
      picks,
      exercises,
      namedLifts(profile),
      new Set(profile.training.preferred_exercise_ids ?? []),
    );
    let request = assemble(
      kept === picks
        ? built
        : buildPlanFromPicks(scaffold, [...kept], exercises),
    );
    let checked = await check(request);
    if (kept !== picks && (!checked.ok || !checked.result?.plan)) {
      request = assemble(built);
      checked = await check(request);
    }
    this.assertProposalValid(checked);

    const current = await this.openProposalPhase(
      record,
      principal,
      input.request_id,
    );
    const response = await plans.createFromScaffold(request, context);
    this.assertProposalValid(response);
    const stored = await this.recordProposal(
      record,
      current,
      principal,
      input,
      response.result!.plan!.version,
      builtInHintKeys(response.result!.validation?.findings ?? []),
    );
    await this.archiveReplacedProposals(stored, context);
    return { state: await this.project(stored, catalog) };
  }

  /**
   * A plan write of the proposal as the setup answers it: errors of the plan
   * service keep their code where the setup knows it (exceptions, planner,
   * access, storage), anything else and every open finding of the check is
   * `PLAN_PROPOSAL_INVALID` with all findings and their fixes.
   */
  private assertProposalValid(response: PlanWriteResponse) {
    if (!response.ok || !response.result?.plan) {
      const error = response.error;
      const code = error?.code as OnboardingErrorCode | undefined;
      if (error && code !== undefined && PLAN_ERRORS_KEPT.has(code))
        throw new OnboardingError(
          code,
          error.message,
          error.retryable,
          error.details,
        );
      throw fail(
        "PLAN_PROPOSAL_INVALID",
        error?.message ?? "Der Planvorschlag konnte nicht gespeichert werden.",
        error?.details ?? [],
      );
    }
    const validation = response.result.validation;
    if (validation === null)
      throw fail(
        "PLAN_PROPOSAL_INVALID",
        "Der Planvorschlag konnte nicht geprüft werden. Es wurde nichts gespeichert.",
      );
    if (validation.valid) return;
    const lines = blockingLines(validation);
    throw fail(
      "PLAN_PROPOSAL_INVALID",
      `Der Vorschlag verletzt ${lines.length === 1 ? "eine Regel" : `${lines.length} Regeln`} und wurde nicht gespeichert. Jeden Befund mit seiner Lösung beheben (andere Übung aus den candidates des Platzes) und den Vorschlag erneut senden.`,
      lines,
    );
  }

  /**
   * True for a second `ai_proposal` right after the first one: it must not
   * create a second draft. Any other step of the setup in between (changed
   * answers, a revision, a new request) moves the revision and ends this.
   * Changes to a stored draft go through update_plan_draft.
   */
  private sentTwice(record: OnboardingRecord, origin: string) {
    const draft = record.session.plan_draft_reference;
    return (
      record.session.status === "REVIEWING_PLAN" &&
      origin === "ai_proposal" &&
      draft?.origin === "ai_proposal" &&
      record.applied[PROPOSED] === record.session.revision &&
      this.clock().getTime() - Date.parse(draft.proposed_at_utc) <
        DUPLICATE_PROPOSAL_MS
    );
  }

  /** The referenced draft with its plan-service validation. */
  async getPlan(raw: unknown, context?: unknown) {
    OnboardingToolInputs.get_onboarding_plan.parse(raw);
    const { record } = await this.open(context);
    if (!record.session.plan_draft_reference)
      throw fail(
        "PLAN_PROPOSAL_REQUIRED",
        "Für diese Einrichtung liegt noch kein Planentwurf vor.",
      );
    const { plan, validation } = await this.referencedPlan(record);
    if (!plan)
      throw fail(
        "PLAN_NOT_FOUND",
        "Der Planentwurf dieser Einrichtung ist nicht mehr abrufbar.",
      );
    return { plan, validation, handoff: this.handoffFor(record, plan) };
  }

  /**
   * Takes the user's explicit release of exactly one revision.
   *
   * Three checks stand between a click and a stored confirmation: the
   * confirmation must name the referenced draft, it must name the revision the
   * draft currently has, and the plan service must consider that revision
   * valid. A review that succeeded earlier is not a confirmation, and a
   * confirmation for an older revision is refused with `STALE_CONFIRMATION`.
   *
   * What it does *not* do: activate anything. On success the setup moves on to
   * `READY_TO_FINISH`, and `finishSetup` activates exactly this revision. The
   * confirm tool calls it right away, because the release is the user's last
   * action and a second button that only repeats it would be a sham.
   */
  async confirmPlan(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run("confirm_onboarding_plan", raw, context, async (input) => {
      const { record, principal } = await this.open(context, input.request_id);
      // A lost acknowledgement must replay the original operation even though
      // that operation has already advanced the revision. Confirming is two
      // steps; a retry after an interruption between them finishes the second.
      if (this.replay(record, input.request_id))
        return {
          state: await this.project(
            await this.prepareAfterConfirm(record, principal, input.request_id),
          ),
          replayed: true,
        };
      this.assertRevision(record, input.expected_revision, input.request_id);
      if (isExpired(record.session, this.clock()))
        throw fail(
          "SESSION_EXPIRED",
          "Diese Einrichtungssitzung ist abgelaufen. Starte die Einrichtung neu.",
        );

      const reference = record.session.plan_draft_reference;
      if (!reference)
        throw fail(
          "PLAN_PROPOSAL_REQUIRED",
          "Ohne Planentwurf kann nichts bestätigt werden.",
        );
      if (input.confirmation.plan_version_id !== reference.plan_version_id)
        throw fail(
          "STALE_CONFIRMATION",
          "Die Bestätigung gehört zu einer anderen Planversion als dem aktuellen Entwurf.",
          [
            `confirmed_plan_version_id=${input.confirmation.plan_version_id}`,
            `draft_plan_version_id=${reference.plan_version_id}`,
          ],
        );
      if (planOutdated(record.session))
        throw fail("PLAN_PROPOSAL_REQUIRED", PLAN_OUTDATED);

      const { plan, validation } = await this.referencedPlan(record);
      if (!plan)
        throw fail(
          "PLAN_NOT_FOUND",
          "Der Planentwurf ist nicht mehr abrufbar. Bitte einen neuen Plan erstellen.",
        );
      // The revision as of *now*, not as of the review: an edit between the
      // review and the click must invalidate the confirmation, which is exactly
      // the "ältere Revision kann nicht unbemerkt bestätigt werden" rule.
      if (input.confirmation.row_revision !== plan.row_revision)
        throw fail(
          "STALE_CONFIRMATION",
          "Der Plan wurde nach deiner Prüfung geändert. Bitte die aktuelle Fassung ansehen und erneut bestätigen.",
          [
            `confirmed_row_revision=${input.confirmation.row_revision}`,
            `current_row_revision=${plan.row_revision}`,
          ],
        );
      // Planner v2 (W4-03): an open finding blocks with every finding and its
      // fix; an exception the user asked for lifts its finding here and
      // takes effect only with the activation in finish_arnold_setup.
      if (!validation?.valid && validation)
        throw fail(
          "PLAN_PROPOSAL_INVALID",
          refusalText(
            "Der Plan lässt sich so nicht bestätigen.",
            blockingReasons(plan, validation),
          ),
          blockingLines(validation),
        );
      if (!validation?.valid)
        throw fail(
          "PLAN_PROPOSAL_INVALID",
          "Dieser Plan ist noch nicht vollständig und kann nicht bestätigt werden.",
          (validation?.errors ?? []).map(
            (issue) => `${issue.code}: ${issue.message}`,
          ),
        );

      const confirmation = {
        plan_version_id: plan.plan_version_id,
        row_revision: plan.row_revision,
        profile_revision: record.session.profile.revision,
        confirmed_at_utc: this.now(),
        session_count: plan.session_count,
        exercise_count: plan.exercise_count,
      };
      const confirmed = await this.commit(
        record,
        { type: "CONFIRM_PLAN" },
        {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_PLAN_CONFIRMED",
          fields: {
            confirmed_plan_version_id: {
              before: null,
              after: confirmation.plan_version_id,
            },
            confirmed_row_revision: {
              before: null,
              after: confirmation.row_revision,
            },
          },
          mutate: (next) => ({
            ...next,
            session: {
              ...next.session,
              confirmed_plan_reference: confirmation,
            },
          }),
        },
      );
      // Both transitions are real machine transitions, run in order, so the
      // documented path PLAN_CONFIRMED -> READY_TO_FINISH holds.
      const stored = await this.prepareAfterConfirm(
        confirmed,
        principal,
        input.request_id,
      );
      return { state: await this.project(stored) };
    });
  }

  /**
   * The second step of a confirmation: PLAN_CONFIRMED -> READY_TO_FINISH.
   *
   * Runs only while the confirmation still stands for the current draft, so a
   * retry can never hand over a plan that changed in between. Anything else
   * is left as it is.
   */
  private async prepareAfterConfirm(
    record: OnboardingRecord,
    principal: OnboardingPrincipal,
    requestId: string,
  ): Promise<OnboardingRecord> {
    if (
      record.session.status !== "PLAN_CONFIRMED" ||
      `${requestId}:handoff` in record.applied ||
      isExpired(record.session, this.clock())
    )
      return record;
    const { plan } = await this.referencedPlan(record);
    if (this.handoffFor(record, plan).status !== "ready_to_finish")
      return record;
    return this.commit(
      record,
      { type: "PREPARE_HANDOFF" },
      {
        principal,
        operationId: `${requestId}:handoff`,
        auditEvent: "ONBOARDING_HANDOFF_PREPARED",
      },
    );
  }

  /**
   * Takes a confirmed plan back into editing at the user's request.
   *
   * The explicit counterpart to the defensive check in `handoffFor`: it voids
   * the confirmation deliberately instead of waiting for a revision to drift.
   */
  async revisePlan(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run("revise_onboarding_plan", raw, context, async (input) => {
      const { record, principal } = await this.open(context, input.request_id);
      // A lost acknowledgement must replay the original operation even though
      // that operation has already advanced the revision.
      if (this.replay(record, input.request_id))
        return {
          state: await this.project(record),
          replayed: true,
        };
      this.assertRevision(record, input.expected_revision, input.request_id);
      const stored = await this.commit(
        record,
        { type: "REVISE_PLAN" },
        {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_PLAN_REVISION_REQUESTED",
          reason: input.reason ?? null,
        },
      );
      return { state: await this.project(stored) };
    });
  }

  /**
   * The handoff for Task 007.
   *
   * A read that also *repairs*: if the draft moved after the confirmation, the
   * session is taken back to `REVIEWING_PLAN` here rather than left claiming a
   * readiness it no longer has. That is what makes a stale handoff impossible to
   * act on even when the change came from the plan editor.
   */
  async prepareSetupHandoff(
    raw: unknown,
    context?: unknown,
  ): Promise<{ handoff: OnboardingHandoff; state: OnboardingState }> {
    OnboardingToolInputs.get_onboarding_handoff.parse(raw);
    const { record, principal } = await this.open(context);
    const { plan } = await this.referencedPlan(record);
    const handoff = this.handoffFor(record, plan);

    if (
      handoff.status === "superseded" &&
      record.session.confirmed_plan_reference &&
      !isExpired(record.session, this.clock())
    ) {
      const repaired = await this.commit(
        record,
        { type: "REVISE_PLAN" },
        {
          principal,
          operationId: `handoff-recheck-${this.newId()}`,
          auditEvent: "ONBOARDING_PLAN_REVISION_REQUESTED",
          reason: "Planrevision weicht von der Bestätigung ab.",
        },
      ).catch(() => record);
      const state = await this.project(repaired);
      return { handoff: state.handoff, state };
    }

    // Preparing is idempotent and only moves a confirmed session forward.
    if (
      handoff.status === "ready_to_finish" &&
      record.session.status === "PLAN_CONFIRMED"
    ) {
      const stored = await this.commit(
        record,
        { type: "PREPARE_HANDOFF" },
        {
          principal,
          operationId: `handoff-${this.newId()}`,
          auditEvent: "ONBOARDING_HANDOFF_PREPARED",
        },
      );
      const state = await this.project(stored);
      return { handoff: state.handoff, state };
    }
    return { handoff, state: await this.project(record) };
  }

  /**
   * Finishes the setup: activates exactly the confirmed plan, then marks the
   * setup completed.
   *
   * Safe to repeat. The activation's request id is derived from the session
   * and the confirmed revision, so a retry after an interruption replays the
   * stored activation instead of activating twice, and a setup that was
   * already completed simply reports so.
   */
  async finishSetup(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run("finish_arnold_setup", raw, context, async (input) => {
      const plans = this.options.plans;
      if (!plans || !this.options.setupFinishAvailable)
        throw fail(
          "PLAN_WRITE_UNAVAILABLE",
          "In dieser Umgebung kann die Einrichtung nicht abgeschlossen werden.",
        );
      const opened = await this.open(context, input.request_id);
      let record = opened.record;
      // Fail closed before anything is activated: a setup with the running
      // goal must not finish where nothing can keep the run profile.
      this.assertRunServiceFor(record.session);
      this.assertMobilityServiceFor(record.session);
      if (record.session.status === "COMPLETED") {
        // A finish whose run or mobility hand-over failed is repeated until
        // it holds.
        await this.applyRunProfile(record.session, context);
        await this.applyMobilityProfile(record.session, context);
        await this.applySetupGoals(record.session, null, context);
        await this.archiveReplacedProposals(record, context, true);
        return {
          state: await this.project(record),
          replayed: true,
        };
      }
      const confirmed = record.session.confirmed_plan_reference;
      if (!confirmed)
        throw fail(
          "CONFIRMATION_REQUIRED",
          "Zuerst den Trainingsplan ausdrücklich bestätigen.",
        );
      if (isExpired(record.session, this.clock()))
        throw fail(
          "SESSION_EXPIRED",
          "Diese Einrichtungssitzung ist abgelaufen. Starte die Einrichtung neu.",
        );
      const activationId = `setup-${record.session.onboarding_session_id}-${confirmed.plan_version_id}-${confirmed.row_revision}`;
      const stored = await plans
        .getPlan({ plan_version_id: confirmed.plan_version_id })
        .catch(() => null);
      // Activated by an earlier, interrupted attempt of this very step.
      const activated =
        stored?.plan.status === "active" &&
        stored.plan.row_revision === confirmed.row_revision + 1 &&
        record.session.status === "READY_TO_FINISH" &&
        record.session.profile.revision === confirmed.profile_revision;
      if (!activated) {
        const { handoff } = await this.prepareSetupHandoff({}, context);
        if (handoff.status !== "ready_to_finish")
          throw fail(
            handoff.status === "superseded"
              ? "HANDOFF_SUPERSEDED"
              : "HANDOFF_NOT_READY",
            handoff.blocked_reason ??
              "Der bestätigte Plan kann gerade nicht übernommen werden.",
          );
        const activation = await plans.activateTrainingPlan(
          {
            request_id: activationId,
            plan_version_id: confirmed.plan_version_id,
            expected_row_revision: confirmed.row_revision,
            confirmation: {
              plan_version_id: confirmed.plan_version_id,
              row_revision: confirmed.row_revision,
              confirmed: true,
            },
          },
          context,
        );
        if (!activation.ok) {
          const error = activation.error!;
          const code = OnboardingErrorCodeSchema.safeParse(error.code);
          throw new OnboardingError(
            code.success ? code.data : "HANDOFF_NOT_READY",
            error.message,
            error.retryable,
            error.details,
          );
        }
        record = (await this.open(context, input.request_id)).record;
      }
      const done = await this.commit(
        record,
        { type: "SETUP_FINISHED", finish_verified: true },
        {
          principal: opened.principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_COMPLETED",
          mutate: (next) => ({
            ...next,
            session: { ...next.session, handoff_status: "completed" },
          }),
        },
      );
      // The user asked for runs: unlike the start weight, losing these
      // answers silently would leave a plan with runs and no run profile.
      await this.applyRunProfile(done.session, context);
      await this.applyMobilityProfile(done.session, context);
      await this.applySetupGoals(
        done.session,
        confirmed.plan_version_id,
        context,
      );
      await this.archiveReplacedProposals(done, context);
      const weight = done.session.profile.person.body_weight_kg;
      if (weight !== undefined && this.options.recordStartWeight)
        // A convenience on top of a finished setup: the setup is stored and
        // stays finished even if this one extra write fails. The same
        // request id makes a repeated finish write it at most once.
        await this.options
          .recordStartWeight(
            weight,
            `setup-weight-${done.session.onboarding_session_id}`,
            context,
          )
          .catch(() => undefined);
      return { state: await this.project(done) };
    });
  }

  /**
   * Creates the suggested goals the user kept and the goals named during the
   * setup. Like the start weight an addition to a finished setup: a refusal
   * leaves the setup finished. The request ids make a repeated finish create
   * each at most once; without a plan version only the named goals are
   * repeated, the suggestions belong to the first finish.
   */
  private async applySetupGoals(
    session: OnboardingRecord["session"],
    planVersionId: string | null,
    context: unknown,
  ) {
    const record = this.options.recordSetupGoals;
    if (!record) return;
    const training = session.profile.training;
    const named = addedSetupGoals(training);
    const suggested = planVersionId
      ? await this.keptSuggestions(training, planVersionId)
      : [];
    // One target per exercise or distance: the user's own figure wins.
    const goals: SetupGoal[] = [
      ...named,
      ...suggested.filter((s) => !named.some((g) => g.key === s.key)),
    ];
    if (!goals.length) return;
    const write = () => record(goals, session.onboarding_session_id, context);
    await write()
      .catch(write)
      .catch((error) => logServerError("setup: goals not stored", error));
  }

  private async keptSuggestions(
    training: OnboardingProfile["training"],
    planVersionId: string,
  ) {
    const stored = await this.options.plans
      ?.getPlan({ plan_version_id: planVersionId })
      .catch(() => null);
    if (!stored) return [];
    const exerciseIds = stored.plan.sessions.flatMap((s) =>
      s.exercises
        .filter((e) => e.status === "active")
        .map((e) => e.exercise_id),
    );
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: SETUP_TIME_ZONE,
    }).format(this.clock());
    return chosenSetupGoals(
      suggestionsForSetup(training, exerciseIds, today),
      training,
    );
  }

  /**
   * A setup with the running goal needs a run service to keep the run
   * profile. Without one the finish is refused, never silently skipped.
   */
  private assertRunServiceFor(session: OnboardingRecord["session"]) {
    if (!wantsRunning(session.profile.training)) return;
    if (this.options.recordRunProfile) return;
    throw fail(
      "PLAN_WRITE_UNAVAILABLE",
      "In dieser Umgebung können Laufangaben nicht gespeichert werden. Die Einrichtung mit dem Ziel „Ausdauer und Laufen“ lässt sich hier nicht abschließen.",
    );
  }

  /**
   * Hands the run details to the run service. The service's own request id
   * rules make this safe to repeat. A refusal is reported, not swallowed.
   */
  private async applyRunProfile(
    session: OnboardingRecord["session"],
    context: unknown,
    changed?: readonly string[],
  ) {
    const run = session.profile.training.run;
    if (!run || !wantsRunning(session.profile.training)) return;
    if (!this.options.recordRunProfile)
      return this.assertRunServiceFor(session);
    try {
      await this.options.recordRunProfile(
        run,
        session.onboarding_session_id,
        context,
        changed,
      );
    } catch (error) {
      logServerError("setup: run profile not stored", error);
      throw new OnboardingError(
        "PLAN_WRITE_UNAVAILABLE",
        "Dein Plan ist aktiv, aber die Laufangaben konnten noch nicht gespeichert werden. Bitte gleich noch einmal versuchen.",
        true,
      );
    }
  }

  /**
   * A setup that holds a mobility answer needs a mobility service to keep it.
   * Without one the finish is refused, never silently skipped.
   */
  private assertMobilityServiceFor(session: OnboardingRecord["session"]) {
    if (session.profile.training.mobility === undefined) return;
    if (this.options.recordMobilityProfile) return;
    throw fail(
      "PLAN_WRITE_UNAVAILABLE",
      "In dieser Umgebung können Mobility-Angaben nicht gespeichert werden. Die Einrichtung mit einer Mobility-Antwort lässt sich hier nicht abschließen.",
    );
  }

  /**
   * Hands the mobility answer to the mobility service, a "no" included. The
   * service's own request id rules make this safe to repeat. A refusal is
   * reported, not swallowed.
   */
  private async applyMobilityProfile(
    session: OnboardingRecord["session"],
    context: unknown,
    change = "",
  ) {
    const mobility = session.profile.training.mobility;
    if (mobility === undefined) return;
    if (!this.options.recordMobilityProfile)
      return this.assertMobilityServiceFor(session);
    try {
      await this.options.recordMobilityProfile(
        mobility,
        `${session.onboarding_session_id}${change}`,
        context,
        session.profile.training.has_mat ?? undefined,
      );
    } catch (error) {
      logServerError("setup: mobility profile not stored", error);
      throw new OnboardingError(
        "PLAN_WRITE_UNAVAILABLE",
        "Dein Plan ist aktiv, aber die Mobility-Angaben konnten noch nicht gespeichert werden. Bitte gleich noch einmal versuchen.",
        true,
      );
    }
  }

  /**
   * The user's click under the consent text: stores the consent, or ends it
   * and deletes the body data (answers, weight entries, weight goals). Works
   * during the setup and after it; the plan itself stays.
   */
  setBodyDataConsent(raw: unknown, context?: unknown) {
    return this.run(
      "set_body_data_consent",
      raw,
      context,
      async ({ request_id, granted, text_version }) => {
        if (granted && text_version !== BODY_CONSENT_TEXT_VERSION)
          throw fail(
            "VALIDATION_ERROR",
            "Der Einwilligungstext wurde geändert. Bitte Arnold neu öffnen und den aktuellen Text lesen. Es wurde nichts geändert.",
          );
        return this.changeBodyConsent(request_id, granted, context);
      },
    );
  }

  /** The same revocation from the chat; there is no granting there. */
  revokeBodyDataConsent(raw: unknown, context?: unknown) {
    return this.run(
      "revoke_body_data_consent",
      raw,
      context,
      async ({ request_id }) =>
        this.changeBodyConsent(request_id, false, context),
    );
  }

  private async changeBodyConsent(
    requestId: string,
    granted: boolean,
    context: unknown,
  ) {
    const { record, principal } = await this.open(context, requestId);
    const replayed = this.replay(record, requestId);
    let stored = record;
    if (!replayed) {
      const at = this.now();
      const cleared = (profile: OnboardingProfile): OnboardingProfile => {
        const { added_goals, ...training } = profile.training;
        const goals = added_goals?.filter((g) => g.kind !== "body_weight");
        return {
          ...profile,
          person: withoutBodyData(profile.person),
          training: goals?.length
            ? { ...training, added_goals: goals }
            : training,
        };
      };
      const before = record.session.profile;
      const next: OnboardingProfile = {
        ...(granted
          ? {
              ...before,
              person: {
                ...before.person,
                body_consent: {
                  text_version: BODY_CONSENT_TEXT_VERSION,
                  granted_at_utc: at,
                },
              },
            }
          : cleared(before)),
        revision: before.revision + 1,
        updated_at_utc: at,
      };
      const finished = record.session.status === "COMPLETED";
      // Giving the consent changes no answer: a plan under review or
      // confirmed stands. Taking answers away is a change like any other.
      const event: OnboardingEvent =
        granted && !finished
          ? { type: "RESUME" }
          : {
              type: "SAVE_PROFILE",
              // A finished setup may hold gaps of older answers.
              profile_complete: finished || isProfileComplete(next),
              path: next.path,
            };
      stored = await this.commit(record, event, {
        principal,
        operationId: requestId,
        auditEvent: "ONBOARDING_PROFILE_UPDATED",
        fields: {
          "person.body_consent": {
            before: hasBodyConsent(before.person),
            after: granted,
          },
        },
        mutate: (r) => ({
          ...r,
          ...(!granted && r.previous_answers
            ? {
                previous_answers: {
                  ...r.previous_answers,
                  profile: cleared(r.previous_answers.profile),
                },
              }
            : {}),
          session: { ...r.session, profile: next },
        }),
      });
    }
    // After the answers, so nothing new is stored meanwhile. If it fails the
    // caller hears so, and the same request deletes on the next try.
    if (!granted && !hasBodyConsent(stored.session.profile.person))
      await this.options.eraseBodyData?.();
    return { state: await this.project(stored), replayed };
  }

  /**
   * Whether the tracker may store body weight for this account. Deployments
   * without accounts have no consent to ask for.
   */
  async bodyDataAllowed(context?: unknown): Promise<boolean> {
    if (!this.options.access.perOwner) return true;
    return this.bodyDataAllowedFor(
      (await this.ownRecord(context))?.session.profile,
    );
  }

  private bodyDataAllowedFor(profile: OnboardingProfile | undefined) {
    return !this.options.access.perOwner || hasBodyConsent(profile?.person);
  }

  /** Ends a setup deliberately. Always possible, never an error. */
  async cancelOnboarding(
    raw: unknown,
    context?: unknown,
  ): Promise<OnboardingResponse> {
    return this.run("cancel_onboarding", raw, context, async (input) => {
      const { record, principal } = await this.open(context, input.request_id);
      if (this.replay(record, input.request_id))
        return {
          state: await this.project(record),
          replayed: true,
        };
      const stored = await this.commit(
        record,
        { type: "CANCEL" },
        {
          principal,
          operationId: input.request_id,
          auditEvent: "ONBOARDING_CANCELLED",
          reason: input.reason ?? null,
        },
      );
      return { state: await this.project(stored) };
    });
  }

  /* ---------------------------------------------------------------- helpers */

  /**
   * Refuses a write built on another revision than the stored one.
   *
   * One exception: a step of this very request (`<request_id>:…`) moved the
   * revision. Then the retry of an interrupted request is still built on the
   * right state and may finish it.
   */
  private assertRevision(
    record: OnboardingRecord,
    expected?: number,
    requestId?: string,
  ) {
    const ownStep =
      requestId !== undefined &&
      Object.entries(record.applied).some(
        ([id, revision]) =>
          id.startsWith(`${requestId}:`) &&
          revision === record.session.revision,
      );
    if (
      expected !== undefined &&
      record.session.revision !== expected &&
      !ownStep
    )
      throw fail(
        "REVISION_CONFLICT",
        "Dieser Einrichtungsstand ist nicht mehr aktuell. Bitte neu laden und die Änderung erneut vornehmen.",
        [`current_revision=${record.session.revision}`],
      );
  }

  /** True when this request id has already been applied to this session. */
  private replay(record: OnboardingRecord, requestId: string): boolean {
    return requestId in record.applied;
  }

  /**
   * The envelope around every write.
   *
   * A refusal returns the *stored* state together with the reason, so a client
   * learns what is true rather than losing the state it had. Nothing is
   * reported as successful before the repository confirmed the write.
   */
  private async run<K extends OnboardingToolName>(
    operation: K,
    raw: unknown,
    context: unknown,
    action: (
      input: ReturnType<(typeof OnboardingToolInputs)[K]["parse"]>,
      catalog: Catalog,
    ) => Promise<{
      state: OnboardingState;
      replayed?: boolean;
    }>,
    precheck?: () => Promise<void>,
  ): Promise<OnboardingResponse> {
    const requestId =
      raw && typeof raw === "object" && "request_id" in raw
        ? String((raw as { request_id: unknown }).request_id)
        : "";
    const catalog = this.catalogReader();
    try {
      const input = OnboardingToolInputs[operation].parse(raw) as ReturnType<
        (typeof OnboardingToolInputs)[K]["parse"]
      >;
      // Refusals that explain more than the deployment's write lock run first:
      // a finished account learns it is finished, not that writes are locked.
      await precheck?.();
      const { state, replayed } = await action(input, catalog);
      return OnboardingResponseSchema.parse({
        ok: true,
        operation,
        request_id: requestId,
        replayed: replayed ?? false,
        state,
        error: null,
      });
    } catch (error) {
      const failure = this.normalize(error);
      // Best effort: show the caller the state that actually stands, so a
      // refusal is informative. A state we cannot read is reported as null
      // rather than guessed.
      let state: OnboardingState | null = null;
      try {
        const { record } = await this.open(context);
        state = await this.project(record, catalog);
      } catch {
        /* no open setup of this caller: nothing to show */
      }
      return {
        ok: false,
        operation,
        request_id: requestId,
        replayed: false,
        state,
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

  /** Normalises anything thrown into an `OnboardingError`. */
  private normalize(error: unknown): OnboardingError {
    if (error instanceof OnboardingError) return error;
    if (error instanceof OnboardingAccessError)
      return new OnboardingError(error.code, error.message);
    if (error instanceof RepositoryConflictError)
      return new OnboardingError("REVISION_CONFLICT", error.message);
    if (
      error &&
      typeof error === "object" &&
      "issues" in error &&
      Array.isArray((error as { issues: unknown[] }).issues)
    )
      return new OnboardingError(
        "VALIDATION_ERROR",
        "Die Angaben sind nicht vollständig oder nicht gültig.",
        false,
        (
          error as { issues: { path: unknown[]; message: string }[] }
        ).issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      );
    return new OnboardingError(
      "STORAGE_UNAVAILABLE",
      "Die Einrichtung ist derzeit nicht verfügbar.",
      true,
    );
  }
}

/** The handoff statuses Task 007 may act on. Everything else must be refused. */
export const ACTIONABLE_HANDOFF_STATUSES: readonly HandoffStatus[] =
  HANDOFF_STATUSES.filter((status) => status === "ready_to_finish");

/**
 * Start minutes of the long run for the card's limits (tester round 2):
 * null without a long run, absent when its minutes are not stored.
 */
function longRunFact(
  runs: readonly {
    run_type: string;
    template: { minutes?: readonly [number, number] | null };
  }[],
): { long_run_min?: number | null } {
  const long = runs.find((r) => r.run_type === "long");
  if (long === undefined) return { long_run_min: null };
  const minutes = long.template.minutes;
  return minutes ? { long_run_min: minutes[0] } : {};
}

/** Focus groups with more sets than without; null when that is unknown. */
function focusGain(
  scaffold: PlannedScaffold,
  dataset: ArnoldDataset,
  active: readonly { exercise_id: string; target_sets?: number | null }[],
): string[] | null {
  try {
    return focusGainOf(
      scaffold.profile,
      scaffold.template.mode,
      catalogForPlanner(dataset),
      active.map((e) => ({
        exercise_id: e.exercise_id,
        sets: e.target_sets ?? null,
      })),
      storedPlacesOf(scaffold.template),
    );
  } catch {
    // The text then promises nothing; the check has its own failure path.
    return null;
  }
}

/** Arnold's figures for the plan card, from the referenced plan. */
function planInsights(
  plan: TrainingPlanVersion,
  profile: OnboardingProfile | null,
  catalog: readonly ArnoldExercise[],
): PlanInsights {
  const muscles = new Map(
    catalog.map((e) => [e.exercise_id, muscleGroupOf(e.primary_muscle)]),
  );
  const training = profile?.training ?? {
    experience: null,
    training_days: undefined,
    run_placement: undefined,
  };
  const insights = buildPlanInsights({
    sessions: plan.sessions
      .map((session) => ({
        session_id: session.session_id,
        preferred_weekday: session.preferred_weekday ?? null,
        exercises: session.exercises
          .filter((item) => item.status === "active")
          .map((item) => ({
            exercise_id: item.exercise_id,
            target_sets: item.target_sets ?? null,
          })),
      }))
      .filter((session) => session.exercises.length > 0),
    runs: (plan.run_sessions ?? [])
      .filter((run) => run.status === "active")
      .map((run) => ({ preferred_weekday: run.preferred_weekday })),
    mobility: (plan.mobility_sessions ?? [])
      .filter((routine) => routine.status === "active")
      .map((routine) => ({
        kind: routine.kind,
        placement: routine.placement,
        weekdays: routine.weekdays,
        after_session_id: routine.after_session_id,
      })),
    muscleOf: (id) =>
      muscles.get(id) ??
      muscleGroupOf(
        plan.sessions
          .flatMap((s) => s.exercises)
          .find((e) => e.exercise_id === id)?.exercise_primary_muscle,
      ),
    groups: MUSCLE_GROUPS,
    experience: training.experience,
    trainingDays: (training.training_days ?? []).map(
      (day) => WEEKDAYS.indexOf(day) + 1,
    ),
    // Answers kept from a deselected running part do not count (K1).
    runPlacement:
      profile && modulesOf(profile.training).running
        ? weekOf(profile.training).placement
        : null,
  });
  const notes = new Map(
    (plan.explanation?.volume_notes ?? []).map((n) => [n.muscle_group, n.note]),
  );
  // The positions behind each figure, also for a plan without a planned
  // week (own, imported, older): here a set counts for the main muscle only.
  const groupOfItem = (
    item: TrainingPlanVersion["sessions"][number]["exercises"][number],
  ) =>
    muscles.get(item.exercise_id) ??
    muscleGroupOf(item.exercise_primary_muscle);
  const activeItems = plan.sessions.flatMap((session) =>
    session.exercises.filter((item) => item.status === "active"),
  );
  return {
    ...insights,
    weekly_sets: insights.weekly_sets.map((row) => ({
      ...row,
      exercises: activeItems
        .filter(
          (item) =>
            (item.target_sets ?? 0) > 0 &&
            groupOfItem(item) === row.muscle_group,
        )
        .map((item) => ({
          plan_item_id: item.plan_item_id,
          sets: item.target_sets as number,
          counted: item.target_sets as number,
        })),
      label:
        MUSCLE_GROUP_LABEL[
          row.muscle_group as keyof typeof MUSCLE_GROUP_LABEL
        ] ?? row.muscle_group,
      note:
        row.min !== null && row.sets < row.min
          ? (notes.get(row.muscle_group as never) ?? null)
          : null,
    })),
    uncounted_exercise_ids: [...insights.uncounted_exercise_ids],
    week: insights.week.map((day) => ({ ...day, kinds: [...day.kinds] })),
    morning_weekdays: [...insights.morning_weekdays],
  };
}

/**
 * The muscle group key of a catalog entry. The tracker stores the German
 * label (account/catalog); a key is taken as it is. Anything else is unknown.
 */
/** Everyday names own and imported plans use for a muscle. */
const MUSCLE_ALIAS: Record<string, MuscleGroup> = {
  lat: "back",
  latissimus: "back",
  trapez: "back",
  rückenstrecker: "back",
  quadrizeps: "legs",
  beinbeuger: "legs",
  oberschenkel: "legs",
  gesäß: "glutes",
  rumpf: "core",
  bauchmuskeln: "core",
  schulter: "shoulders",
  unterarm: "arms",
  wade: "legs",
};

/**
 * The muscle group a stored muscle name counts for: a group ("arms",
 * "Arme"), a single muscle ("biceps", "Bizeps": own and imported plans name
 * those) or an everyday name. Null stays unknown, never a guess.
 */
export function muscleGroupOf(
  primary: string | null | undefined,
): string | null {
  if (!primary) return null;
  const name = primary.trim();
  if ((MUSCLE_GROUPS as readonly string[]).includes(name)) return name;
  const lower = name.toLowerCase();
  const group = Object.entries(MUSCLE_GROUP_LABEL).find(
    ([key, label]) => key === lower || label.toLowerCase() === lower,
  );
  if (group) return group[0];
  const muscle = (Object.keys(MUSCLE_LABEL) as Muscle[]).find(
    (key) => key === lower || MUSCLE_LABEL[key].toLowerCase() === lower,
  );
  if (muscle) return MUSCLE_GROUP_OF[muscle];
  return MUSCLE_ALIAS[lower] ?? null;
}

/* ------------------------------------------------- editable proposal (OBP-005) */

const GENERAL_WARMUP_MINUTES = 5;
const WARMUP_HINT =
  "Vor der ersten Übung zwei, drei leichte Sätze mit wenigen Wiederholungen, dann das Arbeitsgewicht.";

/**
 * The warm-up of one strength session: five minutes in general, then the
 * ramp before the first main exercise (role main, else the first position)
 * from src/analytics/warmup.ts. Without a known weight or repetitions only a
 * hint without numbers: unknown stays unknown.
 */
function sessionWarmup(
  items: TrainingPlanVersion["sessions"][number]["exercises"],
  byId: ReadonlyMap<string, ArnoldExercise>,
): ProposalWarmup {
  const main = items.find((e) => e.exercise_role === "main") ?? items[0];
  const exercise = main && byId.get(main.exercise_id);
  if (!main)
    return {
      general_minutes: GENERAL_WARMUP_MINUTES,
      plan_item_id: null,
      exercise_name: null,
      sets: [],
      note: WARMUP_HINT,
    };
  const basis =
    main.target_load_basis ?? exercise?.default_load_basis ?? "total";
  const reps = main.rep_max ?? main.rep_min;
  const sets =
    exercise?.kind === "plyometric" || reps === null
      ? []
      : warmupSets({
          load_kg: main.target_load_kg,
          reps,
          load_basis: basis,
          step_kg: weightStep(
            exercise?.equipment ?? main.exercise_equipment,
            basis,
          ),
        });
  return {
    general_minutes: GENERAL_WARMUP_MINUTES,
    plan_item_id: main.plan_item_id,
    exercise_name: main.exercise_name,
    sets,
    note: sets.length ? null : WARMUP_HINT,
  };
}

/** `lightest_kg` of an open position the equipment cannot go low enough for. */
function lightestOf(
  profile: OnboardingProfile,
  exercise: ArnoldExercise | undefined,
  item: TrainingPlanVersion["sessions"][number]["exercises"][number],
) {
  const kg =
    item.target_load_kg === null ? loadFloorFor(profile, exercise, item) : null;
  return kg === null ? {} : { lightest_kg: kg };
}

/**
 * Spared areas the exercise loads a little (K2, Kevin 09.12.2026): such
 * exercises stay in the plan, and the card says so next to them.
 */
function spareNote(exerciseId: string, spared: readonly BodyArea[]) {
  const areas = mediumLoadAreas(exerciseId, spared);
  return areas.length ? { spared_areas: areas } : {};
}

/** What the editable proposal card shows besides the plan itself. */
function proposalDetails(
  plan: TrainingPlanVersion,
  profile: OnboardingProfile,
  catalog: readonly ArnoldExercise[],
  spared: readonly BodyArea[] = [],
): PlanProposalDetails {
  const byId = new Map(catalog.map((e) => [e.exercise_id, e]));
  const sessions = plan.sessions
    .map((session) => ({
      session,
      items: session.exercises.filter((e) => e.status === "active"),
    }))
    .filter(({ items }) => items.length > 0);
  const runs = (plan.run_sessions ?? []).filter((r) => r.status === "active");
  return {
    cardio_recommended: wantsFatLoss(profile.training),
    run_placement: modulesOf(profile.training).running
      ? weekOf(profile.training).placement
      : null,
    fixed_weekdays:
      sessions.some(({ session }) => session.preferred_weekday != null) ||
      runs.some((r) => r.preferred_weekday !== null),
    sessions: sessions.map(({ session, items }) => ({
      session_id: session.session_id,
      warmup: sessionWarmup(items, byId),
      exercises: items.map((item) => ({
        plan_item_id: item.plan_item_id,
        ...lightestOf(profile, byId.get(item.exercise_id), item),
        ...spareNote(item.exercise_id, spared),
        equipment_label:
          starterExercise(item.exercise_id)?.equipment_label ?? null,
        can_have_load:
          (item.target_load_basis ??
            byId.get(item.exercise_id)?.default_load_basis) !==
          "bodyweight_only",
      })),
    })),
  };
}
