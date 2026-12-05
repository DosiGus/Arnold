import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useEffect, useState } from "react";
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
import { useArnoldTool } from "../arnold-client.js";
import type { OnboardingView } from "../demo/model.js";
import { cardPlanFrom, cardProfileOf } from "../model/onboarding.js";
import { planGoalLines } from "../model/plan-goals.js";
import { planExtrasOf } from "../model/plan-v2.js";
import { withRunWeek } from "../model/plan-runs.js";
import { PlanScreen, ScreenHeader } from "../onboarding/screens.js";
import { PlanOverview } from "../onboarding/steps.js";

/**
 * The plan screen on Arnold's real plan: reads `get_plan_card` (app only)
 * when it opens. Design and layout are the template's PlanScreen; exercises
 * with an active goal are marked with the goal line.
 */
export function LivePlanScreen({
  view,
  onBack,
  onAsk,
}: {
  view: OnboardingView;
  onBack: () => void;
  onAsk: (sentence: string) => void;
}) {
  const { call } = useArnoldTool("get_plan_card", PlanCardSchema);
  const [card, setCard] = useState<PlanCard | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    call()
      .then(setCard)
      .catch(() => setFailed(true));
  }, [call]);
  // Days and lengths of the runs; the plan shows without them too.
  const runs = useArnoldTool("get_run_week", RunWeekResponseSchema);
  const [week, setWeek] = useState<RunWeekResponse | null>(null);
  const hasRuns = !!card?.plan?.run_sessions?.length;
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
    readDashboard({
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
      .then((d) => setGoals(planGoalLines(d.home)))
      .catch(() => setGoals(undefined));
  }, [readDashboard]);

  if (failed)
    return (
      <Alert
        color="danger"
        variant="soft"
        title="Dein Plan lässt sich gerade nicht laden."
      />
    );
  if (!card) return <p className="m-0 text-secondary">Plan wird geladen …</p>;
  const stored = cardPlanFrom(
    card.plan,
    card.plan_insights,
    card.load_estimates,
  );
  const plan = stored && week ? withRunWeek(stored, week) : stored;
  const live: OnboardingView = {
    ...view,
    plan,
    profile: card.profile ? cardProfileOf(card.profile) : view.profile,
  };
  return (
    <DataLLM
      content={
        card.plan
          ? `Plan-Karte: ${card.plan.name}, ${card.plan.session_count} Trainingseinheiten, Status ${card.plan.status}.`
          : "Plan-Karte: noch kein Trainingsplan."
      }
    >
      {live.plan ? (
        <div className="flex flex-col gap-5">
          <ScreenHeader title="Dein Plan" onBack={onBack} />
          <PlanOverview
            plan={live.plan}
            profile={live.profile}
            onAsk={onAsk}
            goals={goals}
            extras={planExtrasOf(card.plan, card.plan_insights)}
          />
          <Button
            color="secondary"
            variant="soft"
            size="lg"
            block
            onClick={() => onAsk("Ich möchte meinen Plan anpassen.")}
          >
            Plan anpassen
          </Button>
          <p className="m-0 text-center text-sm text-secondary">
            Oder sag im Chat: „Tausche Kniebeuge gegen Beinpresse.“
          </p>
        </div>
      ) : (
        <PlanScreen view={live} onBack={onBack} onAsk={onAsk} />
      )}
    </DataLLM>
  );
}
