import "../index.css";

import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { useRef } from "react";
import type { z } from "zod";
import { OnboardingPlanCardViewSchema } from "../../shared/onboarding-contract.js";
import { useOpeningResult } from "../arnold-client.js";
import { useHostTheme } from "../use-host-theme.js";
import { Flow } from "./flow.js";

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
