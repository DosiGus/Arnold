import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DataLLM } from "skybridge/web";
import { ArnoldDashboardViewSchema } from "../../shared/arnold-view.js";
import {
  PlanCardSchema,
  type PlanCard,
} from "../../shared/onboarding-contract.js";
import {
  RunWeekResponseSchema,
  type RunWeekResponse,
} from "../../shared/run-contract.js";
import {
  PlanContextSchema,
  PlanValidationResultSchema,
  PlanVersionComparisonSchema,
  PlanWriteResponseSchema,
  type PlanAdjustmentEffect,
  type PlanValidationResult,
  type TrainingPlanVersion,
} from "../../shared/plan-contract.js";
import {
  ArnoldCallError,
  newRequestId,
  useArnoldTool,
} from "../arnold-client.js";
import type { OnboardingView } from "../demo/model.js";
import { editsForDraft } from "../model/live-plan-edit.js";
import {
  cardPlanFrom,
  cardProfileOf,
  proposalSessionsOf,
} from "../model/onboarding.js";
import { checkOf, planDecisionNote, watchLine } from "../model/plan-change.js";
import { planGoalLines } from "../model/plan-goals.js";
import { planExtrasOf } from "../model/plan-v2.js";
import { withRunWeek } from "../model/plan-runs.js";
import { DayPicker } from "../onboarding/proposal-week.js";
import { PlanScreen, ScreenHeader } from "../onboarding/screens.js";
import { PlanVersionContext } from "../onboarding/proposal-exercises.js";
import { PlanOverview } from "../onboarding/steps.js";
import {
  createPlanEditor,
  editErrorText,
  UNCHECKED,
  type Checked,
  type DraftRef,
  type PlanEdit,
} from "../onboarding/use-plan-edit.js";
import {
  DraftDecision,
  DraftNotices,
  DraftOutcome,
} from "./card-plan-change.js";
import { deviceZone, Note } from "./card-kit.js";

const OPEN_DRAFT =
  "Es gibt schon einen offenen Entwurf. Öffne ihn und ändere dort weiter, oder verwirf ihn dort.";

type DraftCopy = { from: TrainingPlanVersion; to: TrainingPlanVersion };

const refOf = (plan: TrainingPlanVersion): DraftRef => ({
  plan_version_id: plan.plan_version_id,
  row_revision: plan.row_revision,
  plan,
});

/** A write answer that says no becomes the error the card words. */
function written<T extends { ok: boolean; error?: unknown }>(
  tool: string,
  res: T,
): T {
  if (res.ok) return res;
  const error = res.error as { code?: string; message?: string } | null;
  throw new ArnoldCallError(
    tool,
    error?.code ?? "TOOL_ERROR",
    error?.message ?? "",
  );
}

/**
 * The plan screen on Arnold's real plan: reads `get_plan_card` (app only)
 * when it opens. Design and layout are the template's PlanScreen; exercises
 * with an active goal are marked with the goal line.
 */
export function LivePlanScreen({
  view,
  planVersionId,
  onBack,
  onAsk,
}: {
  view: OnboardingView;
  planVersionId?: string;
  onBack: () => void;
  onAsk: (sentence: string) => void;
}) {
  const { call } = useArnoldTool("get_plan_card", PlanCardSchema);
  const [card, setCard] = useState<PlanCard | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // The version on screen: the one asked for, the active plan, or the draft
  // the user's own changes went into.
  const [versionId, setVersionId] = useState(planVersionId);
  const shownId = useRef(versionId);
  shownId.current = versionId;
  useEffect(() => {
    let active = true;
    call(versionId ? { plan_version_id: versionId } : {})
      .then((next) => {
        if (active) setCard(next);
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [call, versionId, attempt]);

  /* ----------------------------------------------------------- editing */
  // An active plan is never written: the first change makes a draft of it,
  // the change goes there, and only "Übernehmen" makes it count.
  const cardNow = useRef(card);
  cardNow.current = card;
  const draftMade = useRef<DraftRef | null>(null);
  const [pending, setPending] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // Why taking the draft over or discarding it failed: said at those buttons.
  const [decideError, setDecideError] = useState<string | null>(null);
  const [checked, setChecked] = useState<Checked>(UNCHECKED);
  const [starting, setStarting] = useState(false);
  const [openDraftId, setOpenDraftId] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<{
    kind: "applied" | "declined";
    name: string;
    watch: string | null;
    adjustments: PlanAdjustmentEffect[];
  } | null>(null);
  const { call: writeDraft } = useArnoldTool(
    "update_plan_draft",
    PlanWriteResponseSchema,
  );
  const { call: createVersion } = useArnoldTool(
    "create_plan_version",
    PlanWriteResponseSchema,
  );
  const { call: readContext } = useArnoldTool(
    "get_plan_editor_context",
    PlanContextSchema,
  );
  const { call: activate } = useArnoldTool(
    "activate_training_plan",
    PlanWriteResponseSchema,
  );
  const { call: archive } = useArnoldTool(
    "archive_plan_draft",
    PlanWriteResponseSchema,
  );
  const reload = useCallback(async () => {
    const id = shownId.current;
    setCard(await call(id ? { plan_version_id: id } : {}));
  }, [call]);
  const draftEditor = useMemo(
    () =>
      createPlanEditor({
        draft: () => {
          const shown = cardNow.current?.plan;
          return shown?.status === "draft" ? refOf(shown) : draftMade.current;
        },
        readDraft: async () => {
          const id =
            draftMade.current?.plan_version_id ??
            cardNow.current?.plan?.plan_version_id;
          if (!id) return null;
          const fresh = (await call({ plan_version_id: id })).plan;
          return fresh ? refOf(fresh) : null;
        },
        write: (a) => writeDraft(a),
        reload,
        onPending: setPending,
        onError: setEditError,
        onChecked: setChecked,
      }),
    [call, writeDraft, reload],
  );
  // The draft being made from the active plan. A tap that arrives meanwhile
  // waits for it and follows the first change into the draft.
  const making = useRef<Promise<DraftCopy | null> | null>(null);
  const edit = useCallback(
    async (edits: PlanEdit[]): Promise<boolean> => {
      const shown = cardNow.current?.plan;
      if (!shown) return false;
      setOutcome(null);
      setOpenDraftId(null);
      setDecideError(null);
      if (shown.status === "draft") return draftEditor.edit(edits);
      if (shown.status !== "active") return false;
      if (making.current) {
        const copy = await making.current;
        const later = copy && editsForDraft(edits, copy.from, copy.to);
        return later ? draftEditor.edit(later) : false;
      }
      let done: (copy: DraftCopy | null) => void = () => {};
      making.current = new Promise((resolve) => (done = resolve));
      setStarting(true);
      try {
        // A draft that is already open is finished first: never two.
        const open = (await readContext()).drafts[0];
        if (open) {
          setOpenDraftId(open.plan_version_id);
          setEditError(OPEN_DRAFT);
          return false;
        }
        const result = written(
          "create_plan_version",
          await createVersion({
            request_id: newRequestId(),
            source_plan_version_id: shown.plan_version_id,
          }),
        ).result;
        const made = result?.plan?.version;
        const mapped = made ? editsForDraft(edits, shown, made) : null;
        if (!made || !mapped)
          throw new ArnoldCallError("create_plan_version", "UNKNOWN", "");
        // With the check of the untouched copy: what the change brings is new.
        draftMade.current = {
          ...refOf(made),
          validation: result?.validation ?? null,
        };
        shownId.current = made.plan_version_id;
        const first = draftEditor.edit(mapped);
        // Only now: the waiting taps queue behind the first change.
        done({ from: shown, to: made });
        const ok = await first;
        setVersionId(made.plan_version_id);
        return ok;
      } catch (e) {
        setEditError(editErrorText(e));
        return false;
      } finally {
        done(null);
        making.current = null;
        setStarting(false);
      }
    },
    [draftEditor, readContext, createVersion],
  );
  const editor = useMemo(
    () => ({
      edit,
      pending: pending || starting,
      error: editError,
      clearError: () => setEditError(null),
      brought: checked.brought,
      recover: openDraftId
        ? {
            label: "Entwurf öffnen",
            run: () => {
              setVersionId(openDraftId);
              setOpenDraftId(null);
              setEditError(null);
            },
          }
        : null,
    }),
    [edit, pending, starting, editError, checked, openDraftId],
  );
  // A draft opened here is checked as on the card "Planänderung": what locks
  // it is said before the tap. After an edit the edit's own check counts.
  const { call: validate } = useArnoldTool(
    "validate_training_plan",
    PlanValidationResultSchema,
  );
  const { call: compare } = useArnoldTool(
    "compare_plan_versions",
    PlanVersionComparisonSchema,
  );
  const [opened, setOpened] = useState<{
    id: string;
    validation: PlanValidationResult | null;
    keptDays: string[];
    adjustments: PlanAdjustmentEffect[];
  } | null>(null);
  const draftId =
    card?.plan?.status === "draft" ? card.plan.plan_version_id : null;
  // An edit may change what becomes of an adjustment for a while: ask again.
  const revision = opened?.adjustments.length
    ? card?.plan?.row_revision
    : undefined;
  useEffect(() => {
    if (!draftId) return;
    let live = true;
    void Promise.all([
      // Without an answer nothing is locked here; the server still checks.
      validate({ plan_version_id: draftId, timezone: deviceZone() }).catch(
        () => null,
      ),
      readContext()
        .then(async ({ active_plan_version_id: from }) =>
          from
            ? await compare({
                from_plan_version_id: from,
                to_plan_version_id: draftId,
              })
            : null,
        )
        .catch(() => null),
    ]).then(([validation, compared]) => {
      if (live)
        setOpened({
          id: draftId,
          validation,
          keptDays: compared?.kept_days ?? [],
          adjustments: compared?.adjustments ?? [],
        });
    });
    return () => {
      live = false;
    };
  }, [draftId, attempt, revision, validate, compare, readContext]);
  const openedNow = opened?.id === draftId ? opened : null;
  const validation = checked.validation ?? openedNow?.validation ?? null;
  const check = checkOf(validation);
  // The answer to "übernehmen" or "verwerfen" stands at the top: go there.
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (outcome) top.current?.scrollIntoView({ block: "start" });
  }, [outcome]);
  const [deciding, setDeciding] = useState(false);
  const decide = async (kind: "applied" | "declined") => {
    const shown = cardNow.current?.plan;
    if (!shown || shown.status !== "draft" || deciding) return;
    setDeciding(true);
    setEditError(null);
    setDecideError(null);
    try {
      const base = {
        request_id: newRequestId(),
        plan_version_id: shown.plan_version_id,
        expected_row_revision: shown.row_revision,
      };
      const answer =
        kind === "applied"
          ? written(
              "activate_training_plan",
              await activate({
                ...base,
                // The user's own tap on "Übernehmen".
                confirmation: {
                  plan_version_id: shown.plan_version_id,
                  row_revision: shown.row_revision,
                  confirmed: true,
                },
              }),
            )
          : written("archive_plan_draft", await archive(base));
      draftMade.current = null;
      setChecked(UNCHECKED);
      setOutcome({
        kind,
        name: shown.name,
        watch: kind === "applied" ? watchLine(answer.watch_delivery) : null,
        adjustments: answer.result?.activation?.adjustments ?? [],
      });
      // Back to the plan that counts now.
      shownId.current = undefined;
      setVersionId(undefined);
      setAttempt((n) => n + 1);
    } catch (e) {
      setDecideError(editErrorText(e));
      await reload().catch(() => undefined);
    } finally {
      setDeciding(false);
    }
  };
  // Days and lengths of the runs; the plan shows without them too.
  const runs = useArnoldTool("get_run_week", RunWeekResponseSchema);
  const [week, setWeek] = useState<RunWeekResponse | null>(null);
  const hasRuns = !versionId && !!card?.plan?.run_sessions?.length;
  const readWeek = runs.call;
  useEffect(() => {
    if (!hasRuns) return;
    readWeek({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
      .then(setWeek)
      .catch(() => setWeek(null));
  }, [hasRuns, readWeek]);

  // Goal lines of the exercises; the plan shows without them too.
  const dashboard = useArnoldTool(
    "get_arnold_dashboard",
    ArnoldDashboardViewSchema,
  );
  const [goals, setGoals] = useState<Map<string, string>>();
  const readDashboard = dashboard.call;
  useEffect(() => {
    if (versionId) return;
    readDashboard({
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
      .then((d) => setGoals(planGoalLines(d.home)))
      .catch(() => setGoals(undefined));
  }, [readDashboard, versionId]);

  if (failed)
    return (
      <div className="flex flex-col gap-4">
        <ScreenHeader title="Dein Plan" onBack={onBack} />
        <Alert
          color="danger"
          variant="soft"
          title="Dein Plan lässt sich gerade nicht laden."
        />
        <Button
          color="secondary"
          variant="soft"
          onClick={() => {
            setFailed(false);
            setAttempt((n) => n + 1);
          }}
        >
          Erneut versuchen
        </Button>
      </div>
    );
  if (!card) return <p className="m-0 text-secondary">Plan wird geladen …</p>;
  const stored = cardPlanFrom(
    card.plan,
    card.plan_insights,
    card.load_estimates,
  );
  const draft = card.plan?.status === "draft";
  // The run week speaks of the active plan: a draft may have moved its runs.
  const plan = stored && week && !draft ? withRunWeek(stored, week) : stored;
  const live: OnboardingView = {
    ...view,
    plan,
    profile: card.profile ? cardProfileOf(card.profile) : view.profile,
  };
  // Rows with the three dots: on the active plan and on a draft.
  const canEdit =
    card.plan?.status === "active" || card.plan?.status === "draft";
  const sessions = canEdit
    ? proposalSessionsOf({
        plan: card.plan,
        load_estimates: card.load_estimates,
        session: card.profile ? { profile: card.profile } : null,
      })
    : null;
  return (
    <DataLLM
      content={
        outcome
          ? planDecisionNote(outcome.kind, outcome)
          : card.plan
            ? `Plan-Karte: ${card.plan.name}, ${card.plan.session_count} Trainingseinheiten, Status ${card.plan.status}.${draft && check.blockers.length ? ` Der Entwurf lässt sich so nicht übernehmen: ${check.blockers.join(" ")}` : ""}`
            : "Plan-Karte: noch kein Trainingsplan."
      }
    >
      {live.plan ? (
        <div ref={top} className="flex flex-col gap-5">
          <ScreenHeader
            title={draft ? "Dein Planentwurf" : "Dein Plan"}
            onBack={onBack}
          />
          {outcome && (
            <DraftOutcome
              {...outcome}
              onAsk={onAsk}
              onChanged={() => setAttempt((n) => n + 1)}
            />
          )}
          {draft && (
            <Alert
              color="info"
              variant="soft"
              title="Das ist ein Entwurf."
              description="Deine Änderungen gelten erst, wenn du sie übernimmst."
            />
          )}
          <PlanVersionContext.Provider value={card.plan?.plan_version_id}>
            <PlanOverview
              plan={live.plan}
              profile={live.profile}
              onAsk={onAsk}
              goals={goals}
              editing={
                sessions ? { sessions, editor, markGoals: true } : undefined
              }
              // Seen right where the change was made: the card scrolls with
              // the page, so nothing can stay fixed at its edge.
              dayPicker={
                canEdit
                  ? (d) => (
                      <>
                        <DayPicker
                          state={{
                            plan: card.plan,
                            plan_validation: draft ? validation : null,
                          }}
                          sessionId={d.id}
                          editor={editor}
                          always
                        />
                        {draft && (
                          <p className="m-0 px-4 pb-3 text-sm text-secondary">
                            Entwurf: Deine Änderungen gelten erst, wenn du sie
                            unten übernimmst.
                          </p>
                        )}
                      </>
                    )
                  : undefined
              }
              extras={planExtrasOf(card.plan, card.plan_insights)}
            />
          </PlanVersionContext.Provider>
          {draft && (
            <div className="flex flex-col gap-2 rounded-2xl border border-subtle bg-surface p-3">
              <p className="m-0 text-center text-sm text-secondary">
                Entwurf: gilt erst, wenn du ihn übernimmst.
              </p>
              <DraftNotices
                blockers={check.blockers}
                keptDays={openedNow?.keptDays ?? []}
                adjustments={openedNow?.adjustments ?? []}
              />
              {check.hints.map((hint) => (
                <Note key={hint}>Hinweis: {hint}</Note>
              ))}
              {decideError && (
                <Alert
                  color="danger"
                  variant="soft"
                  title={decideError}
                  description="Versuche es noch einmal. Nennt die Meldung eine Stelle, ändere sie zuerst."
                />
              )}
              <DraftDecision
                name={card.plan!.name}
                blocked={check.blockers.length > 0}
                applying={deciding}
                disabled={deciding || editor.pending}
                onApply={() => void decide("applied")}
                onDecline={() => void decide("declined")}
                onAsk={onAsk}
              />
            </div>
          )}
          {!draft && (
            <Button
              color="secondary"
              variant="soft"
              size="lg"
              block
              onClick={() => onAsk("Ich möchte meinen Plan anpassen.")}
            >
              Plan im Chat anpassen
            </Button>
          )}
          <p className="m-0 text-center text-sm text-secondary">
            {draft
              ? "Du kannst den Entwurf auch im Chat weiter anpassen."
              : "Oder ändere eine Übung direkt über die drei Punkte."}
          </p>
        </div>
      ) : (
        <PlanScreen view={live} onBack={onBack} onAsk={onAsk} />
      )}
    </DataLLM>
  );
}
