/**
 * The two cards that wait for the user's yes. "Übernehmen" confirms exactly
 * the draft revision on screen, "Bestätigen" exactly the adjustment shown;
 * one edited in the meantime is loaded again, never confirmed unseen.
 * Nothing takes effect without the click.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Badge } from "@openai/apps-sdk-ui/components/Badge";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useRef, useState } from "react";
import { DataLLM } from "skybridge/web";
import {
  PlanAdjustmentListSchema,
  PlanAdjustmentWriteResponseSchema,
} from "../../shared/plan-adjustment-contract.js";
import {
  PlanContextSchema,
  PlanValidationResultSchema,
  PlanVersionComparisonSchema,
  PlanWriteResponseSchema,
  type PlanAdjustmentEffect,
} from "../../shared/plan-contract.js";
import type { PlanChangeGroup } from "../../shared/plan-change-rows.js";
import type { WatchDelivery } from "../../shared/watch-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import { AnswersKept } from "../onboarding/answers-kept.js";
import {
  adjustmentInput,
  adjustmentModel,
  adjustmentNote,
  applyPlanInput,
  declinePlanInput,
  pickAdjustment,
  planChangeCandidate,
  planChangeModel,
  planChangeNote,
  planDecisionNote,
  STALE_CODES,
  waitsForAdjustment,
  watchLine,
  type PlanChangeModel,
} from "../model/plan-change.js";
import {
  Actions,
  Box,
  Card,
  ChangeRows,
  deviceZone,
  Loading,
  LoadError,
  Note,
  Rows,
  useArmed,
  useCardWrite,
  useLoad,
  WriteAlert,
} from "./card-kit.js";

type Props = {
  onBack: () => void;
  onAsk: (sentence: string) => void;
  /** After a write: the overview reads the new state. */
  onChanged: () => void;
};

type ChangeState =
  | { kind: "none"; reason: "no_active" | "no_draft" | "no_difference" }
  | { kind: "change"; model: PlanChangeModel };

const STATUS = {
  new: { label: "Neu", color: "success" },
  gone: { label: "Entfällt", color: "warning" },
  changed: { label: "Geändert", color: "secondary" },
} as const;

/** One block per unit: what is new, what goes, what changes. */
export function ChangeGroups({ groups }: { groups: PlanChangeGroup[] }) {
  return groups.map((g) => (
    <Box key={g.key}>
      <div className="flex items-start justify-between gap-3">
        <h3 className="heading-xs m-0 min-w-0">{g.title}</h3>
        {g.key !== "plan" && (
          <Badge color={STATUS[g.status].color} variant="soft" size="sm" pill>
            {STATUS[g.status].label}
          </Badge>
        )}
      </div>
      {(g.added.length > 0 || g.removed.length > 0 || g.notes.length > 0) && (
        <ul
          aria-label={`${g.title}: neu und entfallen`}
          className="m-0 flex list-none flex-col gap-1 p-0"
        >
          {g.added.map((name, i) => (
            <li key={`+${i}`}>{g.status === "new" ? name : `Neu: ${name}`}</li>
          ))}
          {g.removed.map((name, i) => (
            <li key={`-${i}`}>Entfällt: {name}</li>
          ))}
          {g.notes.map((note, i) => (
            <li key={`~${i}`}>{note}</li>
          ))}
        </ul>
      )}
      {g.rows.length > 0 && <ChangeRows rows={g.rows} />}
    </Box>
  ));
}

/** Why a draft cannot be taken over, and what became of the user's days. */
export function DraftNotices({
  blockers,
  keptDays,
  adjustments,
}: Pick<PlanChangeModel, "blockers" | "keptDays" | "adjustments">) {
  return (
    <>
      {blockers.length > 0 && (
        <Alert
          color="warning"
          variant="soft"
          title="So lässt sich der Entwurf nicht übernehmen."
          description={
            <ul className="m-0 flex flex-col gap-1 pl-4">
              {blockers.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          }
        />
      )}
      {keptDays.length > 0 && (
        <Alert
          color="info"
          variant="soft"
          title="Deine Trainingstage"
          description={
            <ul className="m-0 flex flex-col gap-1 pl-4">
              {keptDays.map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          }
        />
      )}
      <AdjustmentEffects effects={adjustments} />
    </>
  );
}

/** What the plan change does to an adjustment for a while. */
function AdjustmentEffects({ effects }: { effects: PlanAdjustmentEffect[] }) {
  if (!effects.length) return null;
  return (
    <Alert
      color={effects.every((e) => e.outcome === "carried") ? "info" : "warning"}
      variant="soft"
      title="Deine Anpassung auf Zeit"
      description={
        <ul className="m-0 flex flex-col gap-1 pl-4">
          {effects.map((e) => (
            <li key={e.start_date_local}>{e.message}</li>
          ))}
        </ul>
      }
    />
  );
}

/**
 * The user's yes or no to a draft, the same on every way to it: a locked
 * draft leads to the chat, and discarding asks once more.
 */
export function DraftDecision({
  name,
  blocked,
  applying,
  disabled = false,
  onApply,
  onDecline,
  onAsk,
}: {
  name: string;
  blocked: boolean;
  applying: boolean;
  disabled?: boolean;
  onApply: () => void;
  onDecline: () => void;
  onAsk: (sentence: string) => void;
}) {
  const [discarding, setDiscarding] = useState(false);
  const armed = useArmed(discarding);
  return (
    <Actions
      label={blocked ? "Mit Arnold anpassen" : "Übernehmen"}
      loading={applying}
      disabled={disabled}
      onClick={() => {
        setDiscarding(false);
        if (!blocked) return onApply();
        onAsk(
          `Mein Planentwurf „${name}“ lässt sich nicht übernehmen. Was können wir ändern?`,
        );
      }}
      secondary={{
        label: discarding ? "Wirklich verwerfen?" : "Nicht übernehmen",
        disabled: disabled || (discarding && !armed),
        onClick: () => {
          if (!discarding) return setDiscarding(true);
          setDiscarding(false);
          onDecline();
        },
      }}
    />
  );
}

/** What stands on the card once the user has decided about a draft. */
export function DraftOutcome({
  kind,
  name,
  watch,
  adjustments,
  onAsk,
  onChanged,
}: {
  kind: "applied" | "declined";
  name: string;
  watch: string | null;
  adjustments: PlanAdjustmentEffect[];
  onAsk: (sentence: string) => void;
  onChanged: () => void;
}) {
  return (
    <>
      <Alert
        color={kind === "applied" ? "success" : "info"}
        variant="soft"
        title={
          kind === "applied"
            ? waitsForAdjustment(adjustments)
              ? `„${name}“ ist übernommen.`
              : `„${name}“ gilt ab jetzt.`
            : "Der Entwurf ist verworfen. Dein Plan bleibt, wie er ist."
        }
        description={kind === "applied" ? (watch ?? undefined) : undefined}
      />
      <AdjustmentEffects effects={adjustments} />
      {adjustments.some((e) => e.outcome === "unchanged") && (
        <Button
          color="secondary"
          variant="soft"
          block
          onClick={() =>
            onAsk("Sag meine Anpassung auf Zeit ab, damit mein Plan gilt.")
          }
        >
          Anpassung absagen
        </Button>
      )}
      {kind === "declined" && <AnswersKept onChanged={onChanged} />}
    </>
  );
}

export function PlanChangeCard({ onBack, onAsk, onChanged }: Props) {
  const context = useArnoldTool("get_plan_editor_context", PlanContextSchema);
  const compare = useArnoldTool(
    "compare_plan_versions",
    PlanVersionComparisonSchema,
  );
  const validate = useArnoldTool(
    "validate_training_plan",
    PlanValidationResultSchema,
  );
  const load = useLoad<ChangeState>(async () => {
    const ctx = await context.call();
    const candidate = planChangeCandidate(ctx);
    if (candidate.kind === "none") return candidate;
    const [comparison, validation] = await Promise.all([
      compare.call({
        from_plan_version_id: candidate.from,
        to_plan_version_id: candidate.draft.plan_version_id,
      }),
      validate.call({
        plan_version_id: candidate.draft.plan_version_id,
        timezone: deviceZone(),
      }),
    ]);
    const model = planChangeModel(ctx, comparison, validation);
    return model
      ? { kind: "change", model }
      : { kind: "none", reason: "no_difference" };
  });
  const apply = useCardWrite("activate_training_plan", PlanWriteResponseSchema);
  const decline = useCardWrite("archive_plan_draft", PlanWriteResponseSchema);
  const [done, setDone] = useState<{
    kind: "applied" | "declined";
    model: PlanChangeModel;
    watch?: WatchDelivery;
    adjustments: PlanAdjustmentEffect[];
  } | null>(null);
  const [stale, setStale] = useState(false);
  const title = "Planänderung";

  const send = async (kind: "applied" | "declined", model: PlanChangeModel) => {
    const write = kind === "applied" ? apply : decline;
    const input = kind === "applied" ? applyPlanInput : declinePlanInput;
    (kind === "applied" ? decline : apply).clear();
    const answer = await write.send(
      [kind, model.planVersionId, model.rowRevision],
      (id) => input(model, id),
      (failure) => {
        // The check moved on since the card opened: show why.
        if (failure.code === "PLAN_INVALID") void load.reload();
        if (!STALE_CODES.includes(failure.code)) return;
        write.clear();
        setStale(true);
        void load.reload();
      },
    );
    if (!answer?.ok) return;
    setDone({
      kind,
      model,
      watch: answer.watch_delivery,
      adjustments: answer.result?.activation?.adjustments ?? [],
    });
    onChanged();
  };

  if (done) {
    return (
      <DataLLM
        content={planDecisionNote(done.kind, {
          name: done.model.name,
          adjustments: done.adjustments,
        })}
      >
        <Card title={title} onBack={onBack}>
          <DraftOutcome
            kind={done.kind}
            name={done.model.name}
            watch={watchLine(done.watch)}
            adjustments={done.adjustments}
            onAsk={onAsk}
            onChanged={onChanged}
          />
        </Card>
      </DataLLM>
    );
  }
  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  if (load.data.kind === "none")
    return (
      <DataLLM content="Plan-Änderungskarte: Es wartet keine Änderung auf eine Bestätigung.">
        <Card title={title} onBack={onBack}>
          <Box>
            <p className="m-0 font-medium">
              {load.data.reason === "no_active"
                ? "Es gibt noch keinen aktiven Plan."
                : "Keine Änderung zu bestätigen."}
            </p>
            <Note>
              {load.data.reason === "no_difference"
                ? "Der offene Entwurf unterscheidet sich nicht von deinem Plan."
                : "Es wartet kein Entwurf auf dich."}
            </Note>
          </Box>
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => onAsk("Ich möchte meinen Plan ändern.")}
          >
            Plan ändern
          </Button>
        </Card>
      </DataLLM>
    );
  const model = load.data.model;
  return (
    <DataLLM content={planChangeNote(model)}>
      <Card
        title={title}
        subtitle={`Entwurf „${model.name}“, Version ${model.versionNo}`}
        onBack={onBack}
      >
        {model.openDrafts > 1 && (
          <Note>
            Du hast {model.openDrafts} offene Entwürfe. Gemeint ist der neueste.
          </Note>
        )}
        {stale && (
          <Alert
            color="warning"
            variant="soft"
            title="Der Entwurf wurde inzwischen geändert."
            description="Hier ist der aktuelle Unterschied; übernommen ist noch nichts."
          />
        )}
        <DraftNotices
          blockers={model.blockers}
          keptDays={model.keptDays}
          adjustments={model.adjustments}
        />
        {model.week.length > 0 && (
          <Box>
            <h3 className="heading-xs m-0">Die neue Woche</h3>
            <Rows label="Die neue Woche" items={model.week} />
          </Box>
        )}
        <ChangeGroups groups={model.groups} />
        {model.hints.map((hint) => (
          <Note key={hint}>Hinweis: {hint}</Note>
        ))}
        <WriteAlert error={apply.error ?? decline.error} />
        {model.canWrite ? (
          <DraftDecision
            name={model.name}
            blocked={model.blockers.length > 0}
            applying={apply.pending}
            disabled={decline.pending}
            onApply={() => void send("applied", model)}
            onDecline={() => void send("declined", model)}
            onAsk={onAsk}
          />
        ) : (
          <Note>Übernehmen ist in dieser Ansicht nicht möglich.</Note>
        )}
      </Card>
    </DataLLM>
  );
}

export function PlanAdjustmentCard({ onBack, onAsk, onChanged }: Props) {
  const list = useArnoldTool("get_plan_adjustments", PlanAdjustmentListSchema);
  /** After a conflict the card reads exactly this adjustment again. */
  const target = useRef<string | null>(null);
  const load = useLoad(async () => {
    const answer = await list.call(
      target.current ? { plan_adjustment_id: target.current } : {},
    );
    const view = pickAdjustment(answer);
    return { model: view && adjustmentModel(view), canWrite: answer.can_write };
  });
  const confirm = useCardWrite(
    "confirm_plan_adjustment",
    PlanAdjustmentWriteResponseSchema,
  );
  const cancel = useCardWrite(
    "cancel_plan_adjustment",
    PlanAdjustmentWriteResponseSchema,
  );
  const [written, setWritten] = useState<{
    model: ReturnType<typeof adjustmentModel>;
    watch?: WatchDelivery;
  } | null>(null);
  const title = "Anpassung auf Zeit";

  if (load.failed)
    return (
      <LoadError
        title={title}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={title} onBack={onBack} />;
  const model = written?.model ?? load.data.model;
  if (!model)
    return (
      <DataLLM content="Anpassungskarte: Es gilt der normale Plan; keine Anpassung ist offen.">
        <Card title={title} onBack={onBack}>
          <Box>
            <p className="m-0 font-medium">Es gilt dein normaler Plan.</p>
            <Note>Gerade ist keine Anpassung auf Zeit offen.</Note>
          </Box>
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => onAsk("Ich habe heute nur 20 Minuten.")}
          >
            Heute weniger Zeit
          </Button>
        </Card>
      </DataLLM>
    );

  const send = async (kind: "confirm" | "cancel") => {
    const write = kind === "confirm" ? confirm : cancel;
    (kind === "confirm" ? cancel : confirm).clear();
    const answer = await write.send(
      [kind, model.id, model.rowRevision],
      (id) => adjustmentInput(model, id),
      (failure) => {
        if (failure.code !== "REVISION_CONFLICT") return;
        // Show the newer revision; nothing was confirmed.
        setWritten(null);
        target.current = model.id;
        void load.reload();
      },
    );
    if (!answer?.result) return;
    setWritten({
      model: adjustmentModel(answer.result.plan_adjustment),
      watch: answer.watch_delivery,
    });
    onChanged();
  };
  const line = watchLine(written?.watch);
  const canWrite = load.data.canWrite;
  return (
    <DataLLM content={adjustmentNote(model)}>
      <Card title={model.title} subtitle={model.period} onBack={onBack}>
        {model.status === "cancelled" ? (
          <Alert
            color="info"
            variant="soft"
            title="Abgesagt. Es gilt wieder dein normaler Plan."
          />
        ) : (
          <>
            <Box>
              <h3 className="heading-xs m-0">Einheiten im Zeitraum</h3>
              <Rows label="Einheiten im Zeitraum" items={model.sessions} />
            </Box>
            {model.tooLong.length > 0 && (
              <Alert
                color="warning"
                variant="soft"
                title="Länger als gewünscht"
                description={model.tooLong.join(" ")}
              />
            )}
            {model.groups.length > 0 && (
              <>
                <h3 className="heading-xs m-0">Das ändert sich</h3>
                <ChangeGroups groups={model.groups} />
              </>
            )}
            {model.hints.map((h) => (
              <Note key={h}>{h}</Note>
            ))}
            <Note>{model.back}</Note>
            <WriteAlert error={confirm.error ?? cancel.error} />
            {model.status === "confirmed" ? (
              <>
                <Alert
                  color="success"
                  variant="soft"
                  title={model.confirmedText}
                  description={line ?? undefined}
                />
                {canWrite && (
                  <Button
                    color="secondary"
                    variant="ghost"
                    block
                    loading={cancel.pending}
                    onClick={() => void send("cancel")}
                  >
                    Absagen
                  </Button>
                )}
              </>
            ) : canWrite ? (
              <Actions
                label="Bestätigen"
                loading={confirm.pending}
                disabled={cancel.pending}
                onClick={() => void send("confirm")}
                secondary={{
                  label: "Absagen",
                  onClick: () => void send("cancel"),
                }}
              />
            ) : (
              <Note>Bestätigen ist in dieser Ansicht nicht möglich.</Note>
            )}
          </>
        )}
      </Card>
    </DataLLM>
  );
}
