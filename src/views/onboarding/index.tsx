import "../index.css";

import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { Animate } from "@openai/apps-sdk-ui/components/Transition";
import { useEffect, useRef, useState } from "react";
import {
  DataLLM,
  useOpenExternal,
  useSendFollowUpMessage,
} from "skybridge/web";
import {
  OnboardingPlanCardViewSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import type { z } from "zod";
import { useOpeningResult } from "../arnold-client.js";
import { useHostTheme } from "../use-host-theme.js";
import {
  editedSinceProposal,
  dayNoteOf,
  stepBackOf,
} from "../model/onboarding.js";
import { AppShell } from "./app.js";
import type { Screen } from "./dashboard.js";
import { Stepper } from "./parts.js";
import {
  Building,
  buildFactsOf,
  Done,
  GARMIN_STORE_URL,
  OwnPlan,
  PlanStep,
  ProfileStep,
  useEditorUi,
  WearableStep,
  Welcome,
} from "./steps.js";
import { useSetup } from "./use-setup.js";
import { AnswersCard } from "../live/card-answers.js";
import { WatchPairing } from "../live/watch-pairing.js";

const STEP_INDEX = {
  welcome: 0,
  profile: 1,
  plan: 2,
  wearable: 3,
  done: 4,
} as const;

/** View of `show_arnold_onboarding`: the setup against Arnold's service. */
export default function Onboarding() {
  useHostTheme();
  const opening = useOpeningResult(
    "show_arnold_onboarding",
    OnboardingPlanCardViewSchema,
    "onboarding_view",
  );
  // The card never goes back to loading or to an error once it is up: a host
  // that hands the opening result over again must not rebuild it from an
  // older state. A newer one is taken over by `useSetup`, an older one not.
  const kept = useRef<z.infer<typeof OnboardingPlanCardViewSchema> | null>(
    null,
  );
  if (opening.status === "ok") kept.current = opening.data;
  const data = opening.status === "ok" ? opening.data : kept.current;
  if (!data && opening.status === "pending")
    return <p className="p-4 text-secondary">Arnold wird geladen …</p>;
  if (!data)
    return (
      <main className="mx-auto w-full max-w-xl p-4">
        <Alert
          color="danger"
          variant="soft"
          title="Die Arnold-Karte konnte nicht geladen werden."
          description="Versuche, die Karte im Chat erneut zu öffnen."
        />
      </main>
    );
  return <Flow initial={data.state} openingError={data.plan_error} />;
}

function Flow({
  initial,
  openingError,
}: {
  initial: OnboardingState;
  openingError?: string;
}) {
  const sendFollowUp = useSendFollowUpMessage();
  const s = useSetup(initial, (t) => sendFollowUp(t), openingError);
  const [screen, setScreen] = useState<"setup" | Screen>("setup");
  // "Angaben ändern" while a plan is under review: the answers are shown
  // again; the stored status stays until a new plan is asked for.
  const [editing, setEditing] = useState(Boolean(openingError));
  // Back on the start page: only the card goes there, the answers stay.
  const [onStart, setOnStart] = useState(false);
  /** "Angaben ändern" in the settings after the setup. */
  const [answers, setAnswers] = useState(false);
  const [pairedWatch, setPairedWatch] = useState<string | null>(null);
  // The editor's place outlives the wait for the plan: after a refusal the
  // answers stand as they were left.
  const editorUi = useEditorUi();
  const openExternal = useOpenExternal();
  const { view } = s;

  const missing = view.required
    .filter((r) => r.value === null)
    .map((r) => r.label);
  const context = `Arnold-Einrichtung, Schritt "${view.phase}". ${view.answered} von ${view.total} Pflichtangaben. ${missing.length ? `Es fehlt noch: ${missing.join(", ")}.` : "Alle Pflichtangaben da."}${s.buildingDirect ? " Arnold erstellt den Entwurf in der Karte." : s.building ? " Arnold wartet auf den Planvorschlag." : ""}`;

  const phase =
    onStart && (view.phase === "profile" || view.phase === "plan")
      ? "welcome"
      : (editing || (s.error && s.state.plan_outdated)) && view.phase === "plan"
        ? "profile"
        : view.phase;
  const own = view.profile.path === "own_plan" && phase === "profile";
  const key =
    s.building && (!editing || s.buildingDirect) && !onStart
      ? "building"
      : own
        ? "own"
        : phase;
  // Without strength, runs and mobility arrive after the proposal.
  const missingKinds =
    view.phase === "plan" &&
    !view.profile.strength &&
    (
      [
        ["run", view.profile.run],
        ["mobility", view.profile.mobility],
        ["morning", view.profile.morning],
      ] as const
    ).some(
      ([kind, chosen]) =>
        chosen && !view.plan?.days.some((d) => d.kind === kind),
    );
  // The user may send their own plan again, or ChatGPT is still adding.
  const expecting = (own && view.phase === "plan") || missingKinds;
  const { watch } = s;
  useEffect(() => watch(expecting), [watch, expecting]);

  // Data that arrives (a poll, a reload after an edit, a proposal from the
  // chat) never closes the answers the user is editing and never moves the
  // card to another step: only the user's own taps and their own request for
  // a plan do ("Zurück zum Planvorschlag" is always at hand).

  const showStep = (i: number) => {
    setOnStart(i === 0);
    setEditing(i === 1);
  };
  // Every step can be left backwards until the setup is finished.
  const reviewable = s.state.session.status !== "COMPLETED";
  const goStep = (i: number) => {
    if (view.phase !== "wearable") return showStep(i);
    if (!reviewable || s.busy) return;
    void s.revise().then((ok) => {
      if (ok) showStep(i);
    });
  };
  const index = STEP_INDEX[phase];
  // While the plan is made nothing can be changed: no way back, no other step.
  // Only a wait through the chat that has run into its hint can be left (the
  // user may want to change the answers or ask again); Arnold's own build
  // ends by itself, with the plan or with the reason.
  const locked =
    key === "building" && (s.buildingDirect || s.buildHint === null);
  // The refusal of the plan build stands at the button that asked for it.
  const alert =
    key === "profile" &&
    (s.buildError !== null ||
      (s.error !== null && s.error === dayNoteOf(view.profile).message))
      ? null
      : s.error;
  const onBack =
    phase === "wearable" && view.wearable === "connect"
      ? () => s.chooseWearable("open")
      : locked ||
          phase === "done" ||
          index === 0 ||
          (index === 3 && !reviewable)
        ? undefined
        : () => goStep(stepBackOf(index, key === "building"));

  if (screen !== "setup" && answers)
    return (
      <main className="mx-auto flex w-full max-w-xl min-w-0 flex-col gap-6 overflow-x-hidden p-4">
        <AnswersCard
          onBack={() => setAnswers(false)}
          onAsk={(t) => void sendFollowUp(t)}
          onChanged={() => void s.reload().catch(() => undefined)}
        />
      </main>
    );
  if (screen !== "setup")
    return (
      <DataLLM content="Arnold-Überblick nach der Einrichtung.">
        <main className="mx-auto flex w-full max-w-xl min-w-0 flex-col gap-6 overflow-x-hidden p-4">
          <AppShell
            initial={screen}
            view={view}
            onAsk={(t) => void sendFollowUp(t)}
            onEditProfile={() => setAnswers(true)}
          />
        </main>
      </DataLLM>
    );

  return (
    <DataLLM content={context}>
      <main className="mx-auto flex w-full max-w-xl min-w-0 flex-col gap-6 overflow-x-hidden p-4">
        <Stepper
          index={STEP_INDEX[phase]}
          complete={phase === "done"}
          onBack={onBack}
          onStep={
            locked || (phase === "wearable" && !reviewable) ? undefined : goStep
          }
        />

        {alert && <Alert color="danger" variant="soft" title={alert} />}

        <Animate
          initial={{ opacity: 0, y: 10 }}
          enter={{ opacity: 1, y: 0, duration: 280 }}
          exit={{ opacity: 0, duration: 100 }}
        >
          <div key={key}>
            {key === "building" && (
              <Building
                started={s.buildStarted}
                hint={s.buildHint}
                facts={buildFactsOf(view.profile)}
                onAskAgain={s.askAgain}
              />
            )}
            {key === "welcome" && (
              <Welcome
                update={(change) => {
                  setOnStart(false);
                  setEditing(true);
                  s.update(change);
                }}
              />
            )}
            {key === "own" && <OwnPlan update={s.update} />}
            {key === "profile" && (
              <ProfileStep
                view={view}
                busy={s.busy}
                update={s.update}
                ui={editorUi}
                buildError={s.buildError}
                losesEdits={
                  view.phase === "plan" && editedSinceProposal(s.state)
                }
                onCreate={() => {
                  void s.createPlan().then((ok) => {
                    if (ok) setEditing(false);
                  });
                }}
              />
            )}
            {(key === "profile" || key === "own") && view.phase === "plan" && (
              <Button
                color="secondary"
                variant="soft"
                block
                className="mt-4"
                onClick={() => showStep(2)}
              >
                Zurück zum Planvorschlag
              </Button>
            )}
            {key === "plan" && (
              <PlanStep
                view={view}
                state={s.state}
                reload={s.reload}
                busy={s.busy}
                update={s.update}
                onConfirm={() => void s.confirmPlan()}
                onRebuild={() => void s.createPlan(true)}
                onBack={() => setEditing(true)}
                onAsk={(t) => void sendFollowUp(t)}
              />
            )}
            {key === "wearable" && (
              <WearableStep
                view={view}
                busy={s.busy}
                // The plan only becomes active when the step is left for good.
                onChoose={(c) => {
                  if (c === "connect") return s.chooseWearable(c);
                  void s.finish().then((ok) => {
                    if (ok) s.chooseWearable(c);
                  });
                }}
                onFinish={() =>
                  void s.finish().then((ok) => {
                    if (ok) s.chooseWearable(pairedWatch ? "paired" : "later");
                  })
                }
                onOpenStore={() => {
                  if (GARMIN_STORE_URL) openExternal(GARMIN_STORE_URL);
                }}
                pairing={
                  pairedWatch ? (
                    <Alert
                      color="success"
                      variant="soft"
                      title={`${pairedWatch} ist mit Arnold verbunden.`}
                      description="Mit „Fertig“ wird dein Plan aktiv und kommt auf die Uhr."
                    />
                  ) : (
                    <WatchPairing onPaired={setPairedWatch} />
                  )
                }
              />
            )}
            {key === "done" && (
              <Done
                view={view}
                onNext={() => setScreen("training")}
                onDashboard={() => setScreen("dashboard")}
                onSettings={() => setScreen("settings")}
              />
            )}
          </div>
        </Animate>
      </main>
    </DataLLM>
  );
}
