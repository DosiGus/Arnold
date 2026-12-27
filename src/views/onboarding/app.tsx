import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useCallback, useEffect, useState } from "react";
import { DataLLM } from "skybridge/web";
import {
  ArnoldDashboardViewSchema,
  type ArnoldDashboardView,
} from "../../shared/arnold-view.js";
import { MarkRecapSeenOutputSchema } from "../../shared/recap-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import { PlanAdjustmentCard } from "../live/card-plan-change.js";
import { onDataChanged } from "../live/data-changed.js";
import { dashboardModel } from "../model/dashboard.js";
import type { OnboardingView } from "../demo/model.js";
import { Dashboard, type Screen } from "./dashboard.js";
import { LivePlanScreen } from "../live/plan.js";
import {
  LiveTrainingScreen,
  useOpenReplacement,
  useTrainingBackup,
} from "../live/training.js";
import { LiveGoalsScreen } from "../live/goals.js";
import { LiveStatsScreen } from "../live/stats.js";
import { LiveHealthScreen } from "../live/health.js";
import { LiveSettingsScreen } from "../live/settings.js";
import { HistoryCard } from "../live/card-history.js";
import { useTopOnChange } from "../live/scroll-top.js";
import type { DashboardData, TrainingKind } from "../demo/dashboard.js";
import { cardioDayOf } from "../model/training.js";
import { recordsScreenModel, runRecordsScreenModel } from "../model/records.js";
import { RecordsScreen, ScreenHeader } from "./screens.js";

const SCREEN_TITLE: Partial<Record<Screen, string>> = {
  records: "Rekorde",
  history: "Deine Einheiten",
  goals: "Ziele",
  stats: "Trainingsentwicklung",
};

/**
 * What stands where Arnold's figures belong until they are there: loading, or
 * the error with a retry. Never a stand-in figure.
 */
export function Waiting({
  screen,
  failed,
  onRetry,
  onBack,
}: {
  screen: Screen;
  failed: boolean;
  onRetry: () => void;
  onBack: () => void;
}) {
  const title = SCREEN_TITLE[screen];
  return (
    <div className="flex flex-col gap-4">
      {title && <ScreenHeader title={title} onBack={onBack} />}
      {failed ? (
        <>
          <Alert
            color="danger"
            variant="soft"
            title="Deine Daten lassen sich gerade nicht laden."
          />
          <Button color="secondary" variant="soft" block onClick={onRetry}>
            Noch einmal versuchen
          </Button>
        </>
      ) : (
        <p className="m-0 text-secondary">Wird geladen …</p>
      )}
    </div>
  );
}

/** Everything after the setup: dashboard and the screens it opens. */
export function AppShell({
  view,
  onAsk,
  onEditProfile,
  initial = "dashboard",
  dashboard: givenDashboard,
  source: givenSource,
  onRefresh: givenRefresh,
}: {
  /** The overview figures, when the view already has them. */
  dashboard?: DashboardData;
  /** The dashboard answer those figures come from. */
  source?: ArnoldDashboardView;
  /** Reads the dashboard again (after a write on a screen). */
  onRefresh?: () => Promise<void>;
  initial?: Screen;
  view: OnboardingView;
  onAsk: (sentence: string) => void;
  /** Back to the setup form (or, in the standalone view, a chat sentence). */
  onEditProfile: () => void;
}) {
  // Without a dashboard answer (the shell after the setup) it is read here.
  const own = !givenSource;
  const { call } = useArnoldTool(
    "get_arnold_dashboard",
    ArnoldDashboardViewSchema,
  );
  const [loaded, setLoaded] = useState<ArnoldDashboardView | null>(null);
  const [failed, setFailed] = useState(false);
  /** Rejects when it failed, for a screen that says so itself. */
  const read = useCallback(() => {
    setFailed(false);
    return call({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone })
      .then(setLoaded)
      .catch((e: unknown) => {
        setFailed(true);
        throw e;
      });
  }, [call]);
  const reload = useCallback(() => read().catch(() => undefined), [read]);
  useEffect(() => {
    if (!own) return;
    void reload();
    // A screen saved something: read the overview again.
    return onDataChanged(() => void reload());
  }, [own, reload]);
  const source = givenSource ?? loaded ?? undefined;
  const dashboard =
    givenDashboard ?? (source ? dashboardModel(source) : undefined);
  const onRefresh = givenRefresh ?? read;

  const { call: markRecapSeen } = useArnoldTool(
    "mark_recap_seen",
    MarkRecapSeenOutputSchema,
  );
  // A failed marker is not shown: at worst the recap returns once.
  const recapSeen = (workoutId: string) =>
    void markRecapSeen({ workout_id: workoutId }).catch(() => undefined);

  const trainingBackup = useTrainingBackup();
  const [screen, setScreen] = useState<Screen>(initial);
  const replaceFailure = useOpenReplacement(trainingBackup, screen);
  /** Kept above the screens: discarding leads straight back to the overview. */
  const [discarded, setDiscarded] = useState<string | null>(null);
  const [kind, setKind] = useState<TrainingKind>("strength");
  /**
   * What the user picked for the training card: a session (a missed one) or
   * an open training to go on with.
   */
  const [picked, setPicked] = useState<string | null>(null);
  const [resumed, setResumed] = useState<string | null>(null);
  const go = (
    next: Screen,
    k?: TrainingKind,
    sessionId?: string,
    workoutId?: string,
  ) => {
    if (k) setKind(k);
    setPicked(sessionId ?? null);
    setResumed(workoutId ?? null);
    setScreen(next);
  };
  const back = () => setScreen("dashboard");
  useTopOnChange(screen);
  const waiting = (
    <Waiting
      screen={screen}
      failed={failed}
      onRetry={() => void reload()}
      onBack={back}
    />
  );
  return (
    <>
      <DataLLM content={discarded} />
      <div key={screen} className="flex flex-col gap-4">
        {own && failed && source && screen !== "goals" && (
          <Alert
            color="warning"
            variant="soft"
            title="Der Stand ließ sich nicht neu laden und ist nicht ganz aktuell."
          />
        )}
        {replaceFailure && (
          <Alert color="warning" variant="soft" title={replaceFailure} />
        )}
        {screen === "dashboard" &&
          (dashboard ? (
            <Dashboard
              d={dashboard}
              onAsk={onAsk}
              go={go}
              onRecapSeen={recapSeen}
            />
          ) : (
            waiting
          ))}
        {screen === "plan" && (
          <LivePlanScreen view={view} onBack={back} onAsk={onAsk} />
        )}
        {screen === "training" && (
          <LiveTrainingScreen
            kind={kind}
            sessionId={picked ?? dashboard?.next?.sessionId ?? null}
            workoutId={resumed}
            cardio={cardioDayOf(source)}
            watch={
              source?.watch_delivery === "delivered" ||
              source?.watch_delivery === "pending"
            }
            backup={trainingBackup.backup}
            onDiscarded={setDiscarded}
            onBack={back}
          />
        )}
        {screen === "records" &&
          (source ? (
            <RecordsScreen
              onBack={back}
              records={recordsScreenModel(source.home)}
              runRecords={runRecordsScreenModel(source.home)}
            />
          ) : (
            waiting
          ))}
        {screen === "history" &&
          (source ? (
            <HistoryCard
              source={source}
              workoutId={null}
              onBack={back}
              onAsk={onAsk}
            />
          ) : (
            waiting
          ))}
        {screen === "goals" &&
          (source ? (
            <LiveGoalsScreen
              source={source}
              onBack={back}
              onRefresh={onRefresh}
            />
          ) : (
            waiting
          ))}
        {screen === "stats" &&
          (source ? (
            <LiveStatsScreen source={source} onBack={back} />
          ) : (
            waiting
          ))}
        {screen === "adjustment" && (
          <PlanAdjustmentCard
            onBack={back}
            onAsk={onAsk}
            onChanged={() => void onRefresh().catch(() => undefined)}
          />
        )}
        {screen === "health" && (
          <LiveHealthScreen onBack={back} onConsent={() => go("settings")} />
        )}
        {screen === "settings" && (
          <LiveSettingsScreen
            view={view}
            watchDelivery={source?.watch_delivery}
            onBack={back}
            onEditProfile={onEditProfile}
          />
        )}
      </div>
    </>
  );
}
