/**
 * "Angaben ändern" once Arnold is set up (owner, 22.12.2026): the setup's own
 * questions with every stored answer. Taps stay in the card until the button:
 * then the answers are saved together and a new draft is built from them. The
 * active plan stays as it is until the user confirms the draft on the plan
 * change card; workouts and weights are untouched.
 */
import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useMemo, useState } from "react";
import { DataLLM } from "skybridge/web";
import {
  OnboardingResponseSchema,
  OnboardingStateSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  PlanContextSchema,
  PlanWriteResponseSchema,
} from "../../shared/plan-contract.js";
import { BODY_CONSENT_TEXT_VERSION } from "../../shared/body-consent.js";
import { cardWords } from "../../shared/card-words.js";
import { ArnoldCallError, useArnoldTool } from "../arnold-client.js";
import {
  askForArea,
  cardViewOf,
  editedStateOf,
  patchOf,
  type CardProfile,
} from "../model/onboarding.js";
import { ProfileStep } from "../onboarding/steps.js";
import {
  Card,
  Loading,
  LoadError,
  Note,
  useCardWrite,
  useLoad,
} from "./card-kit.js";
import { PlanChangeCard } from "./card-plan-change.js";

const TITLE = "Deine Angaben";

type Props = {
  onBack: () => void;
  onAsk: (sentence: string) => void;
  /** After a write: the overview reads the new state. */
  onChanged: () => void;
};

export function AnswersCard({ onBack, onAsk, onChanged }: Props) {
  const read = useArnoldTool("get_onboarding_state", OnboardingStateSchema);
  const context = useArnoldTool("get_plan_editor_context", PlanContextSchema);
  const load = useLoad(async () => {
    const state = await read.call().catch((e: unknown) => {
      // No finished setup to change (Arnold's answer): the chat helps.
      if (e instanceof ArnoldCallError && !e.retryable) return null;
      throw e;
    });
    const plans = await context.call();
    const active = plans.families
      .flatMap((f) => f.versions)
      .find((v) => v.plan_version_id === plans.active_plan_version_id);
    return { state, active: active ?? null };
  });
  const [drafted, setDrafted] = useState(false);
  if (drafted)
    return (
      <PlanChangeCard onBack={onBack} onAsk={onAsk} onChanged={onChanged} />
    );
  if (load.failed)
    return (
      <LoadError
        title={TITLE}
        onBack={onBack}
        onRetry={() => void load.reload()}
      />
    );
  if (!load.data) return <Loading title={TITLE} onBack={onBack} />;
  const { state, active } = load.data;
  // An own plan has no week to build from the answers.
  if (
    state?.session.status !== "COMPLETED" ||
    state.session.profile.path !== "arnold_plan"
  )
    return (
      <Card title={TITLE} onBack={onBack}>
        <Note>Diese Angaben änderst du mit Arnold im Chat.</Note>
        <Button
          color="secondary"
          variant="soft"
          size="lg"
          block
          onClick={() => onAsk("Ich möchte meine Angaben ändern.")}
        >
          Im Chat ändern
        </Button>
      </Card>
    );
  return (
    <Answers
      state={state}
      active={active}
      onBack={onBack}
      onChanged={onChanged}
      onDrafted={() => setDrafted(true)}
    />
  );
}

function Answers({
  state: opened,
  active,
  onBack,
  onChanged,
  onDrafted,
}: {
  state: OnboardingState;
  active: { plan_family_id: string; name: string } | null;
  onBack: () => void;
  onChanged: () => void;
  onDrafted: () => void;
}) {
  const [stored, setStored] = useState(opened);
  const [taps, setTaps] = useState<Partial<CardProfile>>({});
  const save = useCardWrite(
    "update_onboarding_profile",
    OnboardingResponseSchema,
  );
  const build = useCardWrite("create_training_plan", PlanWriteResponseSchema);
  const consent = useCardWrite(
    "set_body_data_consent",
    OnboardingResponseSchema,
  );
  const [saved, setSaved] = useState(false);
  const patch = useMemo(
    () => patchOf(stored.session.profile, taps),
    [stored, taps],
  );
  const view = useMemo(
    () => askForArea(cardViewOf(editedStateOf(stored, patch), "later")),
    [stored, patch],
  );

  const create = async () => {
    save.clear();
    build.clear();
    if (patch) {
      const answer = await save.send(
        [stored.session.revision, patch],
        (request_id) => ({
          request_id,
          expected_revision: stored.session.revision,
          profile: patch,
        }),
      );
      if (!answer?.state) return;
      setStored(answer.state);
      setTaps({});
      setSaved(true);
      onChanged();
    }
    const revision = patch
      ? stored.session.revision + 1
      : stored.session.revision;
    const answer = await build.send(
      ["draft", revision, active?.plan_family_id],
      (request_id) => ({
        request_id,
        name: active?.name ?? "Trainingsplan",
        ...(active ? { plan_family_id: active.plan_family_id } : {}),
        sessions: [],
        // Arnold's own choice for every place, from the answers just saved.
        picks: [],
      }),
    );
    if (answer?.ok) onDrafted();
  };
  const failure = save.error ?? build.error;
  return (
    <DataLLM
      content={`Angaben-Karte nach der Einrichtung: ${patch ? "ungespeicherte Änderungen" : "gespeicherter Stand"}. Der aktive Plan gilt weiter, bis der Nutzer einen neuen Entwurf bestätigt.`}
    >
      <Card title={TITLE} onBack={onBack}>
        <Note>
          Ändere, was nicht mehr passt. Danach zeigt dir Arnold einen neuen
          Entwurf. Dein Plan gilt weiter, bis du ihn übernimmst. Trainings und
          Gewichte bleiben.
        </Note>
        <ProfileStep
          view={view}
          busy={save.pending ? "save" : build.pending ? "plan" : null}
          update={(change) => setTaps((t) => ({ ...t, ...change }))}
          buildError={failure ? cardWords(failure.message) : null}
          losesEdits={false}
          bodyConsent={{
            pending: consent.pending,
            error: consent.error ? cardWords(consent.error.message) : null,
            onGrant: () =>
              void consent
                .send([BODY_CONSENT_TEXT_VERSION], (request_id) => ({
                  request_id,
                  granted: true,
                  text_version: BODY_CONSENT_TEXT_VERSION,
                }))
                .then((answer) => {
                  if (answer?.state) setStored(answer.state);
                }),
          }}
          finished
          onCreate={() => void create()}
        />
        {build.error && saved && (
          <Alert
            color="info"
            variant="soft"
            title="Deine Angaben sind gespeichert, dein Plan ist unverändert."
          />
        )}
      </Card>
    </DataLLM>
  );
}
