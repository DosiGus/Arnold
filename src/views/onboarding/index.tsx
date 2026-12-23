import "../index.css";

import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  OnboardingPlanCardViewSchema,
  OnboardingStateSchema,
  OnboardingViewSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  ArnoldCallError,
  useArnoldTool,
  useOpeningResult,
} from "../arnold-client.js";
import { useHostTheme } from "../use-host-theme.js";
import { Flow } from "./flow.js";

/** An incomplete opening result usually completes itself right away. */
export const INCOMPLETE_GRACE_MS = 1500;
/** Without any result for this long the card reads the state itself. */
export const PENDING_GRACE_MS = 20_000;

/** How long to wait before the card reads the state itself; null: not at all. */
export const recoveryDelayOf = (
  status: "pending" | "incomplete" | "ok" | "error",
): number | null =>
  status === "incomplete"
    ? INCOMPLETE_GRACE_MS
    : status === "pending"
      ? PENDING_GRACE_MS
      : null;

/** View of `show_arnold_onboarding`: the setup against Arnold's service. */
export default function Onboarding() {
  useHostTheme();
  const opening = useOpeningResult(
    "show_arnold_onboarding",
    OnboardingPlanCardViewSchema,
    "onboarding_view",
  );
  const { call: read } = useArnoldTool(
    "get_onboarding_state",
    OnboardingStateSchema,
  );
  const { call: open } = useArnoldTool(
    "show_arnold_onboarding",
    OnboardingViewSchema,
  );
  // The card never goes back to loading or to an error once it is up: a host
  // that hands the opening result over again must not rebuild it from an
  // older state. A newer one is taken over by `useSetup`, an older one not.
  const kept = useRef<{ state: OnboardingState; plan_error?: string } | null>(
    null,
  );
  const [fetched, setFetched] = useState<OnboardingState | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  if (opening.status === "ok") kept.current = opening.data;
  else if (fetched && !kept.current) kept.current = { state: fetched };
  const data = kept.current;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setFetched(
        await read().catch(async (e: unknown) => {
          // Nothing stored yet: the opening call never got through.
          if (e instanceof ArnoldCallError && e.code === "SESSION_NOT_FOUND")
            return (await open()).state;
          throw e;
        }),
      );
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [read, open]);

  const delay = data ? null : recoveryDelayOf(opening.status);
  useEffect(() => {
    if (delay === null) return;
    const timer = setTimeout(() => void reload(), delay);
    return () => clearTimeout(timer);
  }, [delay, reload]);

  if (data) return <Flow initial={data.state} openingError={data.plan_error} />;
  if (opening.status !== "error" && !failed)
    return (
      <p role="status" className="p-4 text-secondary">
        Arnold wird geladen …
      </p>
    );
  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-3 p-4">
      <Alert
        color="danger"
        variant="soft"
        title="Die Arnold-Karte konnte nicht geladen werden."
        description={
          opening.status === "error"
            ? opening.error.message
            : "Prüfe deine Verbindung und lade die Karte noch einmal."
        }
      />
      <Button
        color="primary"
        block
        loading={loading}
        onClick={() => void reload()}
      >
        Erneut laden
      </Button>
    </main>
  );
}
