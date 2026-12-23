import { Alert } from "@openai/apps-sdk-ui/components/Alert";
import { Button } from "@openai/apps-sdk-ui/components/Button";
import { useState } from "react";
import {
  OnboardingResponseSchema,
  OnboardingStateSchema,
} from "../../shared/onboarding-contract.js";
import { useArnoldTool } from "../arnold-client.js";
import { useCardWrite, useLoad, WriteAlert } from "../live/card-kit.js";

/** What the card says and offers about answers changed before a "no". */
export function AnswersKeptNotice({
  restored,
  busy,
  onRestore,
}: {
  restored: boolean;
  busy: boolean;
  onRestore: () => void;
}) {
  if (restored)
    return (
      <Alert
        color="success"
        variant="soft"
        title="Deine Trainingsangaben sind zurückgesetzt."
        description="Training, Laufen und Mobility passen wieder zu deinem aktiven Plan. Deine Angaben zur Person sind unverändert."
      />
    );
  return (
    <div className="flex flex-col gap-3">
      <Alert
        color="info"
        variant="soft"
        title="Deine geänderten Angaben bleiben gespeichert."
        description="Der nächste neue Plan richtet sich danach. Zurücksetzen nimmt alle Änderungen an Training, Laufen und Mobility zurück, die du seit deinem aktiven Plan gemacht hast. Gewicht, Größe, Alter und geschonte Bereiche bleiben."
      />
      <Button
        color="secondary"
        variant="soft"
        block
        loading={busy}
        onClick={onRestore}
      >
        Trainingsangaben zurücksetzen
      </Button>
    </div>
  );
}

/**
 * After "Nicht übernehmen": the draft is gone, the answers it was built from
 * are not. Shows nothing when no changed answers are stored.
 */
export function AnswersKept({ onChanged }: { onChanged?: () => void }) {
  const read = useArnoldTool("get_onboarding_state", OnboardingStateSchema);
  const load = useLoad(() => read.call());
  const write = useCardWrite(
    "update_onboarding_profile",
    OnboardingResponseSchema,
  );
  const [restored, setRestored] = useState(false);
  const state = load.data;
  if (!restored && state?.answers_restorable !== true) return null;
  return (
    <>
      <AnswersKeptNotice
        restored={restored}
        busy={write.pending}
        onRestore={() =>
          void write
            .send(["restore", state?.session.revision], (request_id) => ({
              request_id,
              restore_previous: true,
            }))
            .then((answer) => {
              if (!answer) return;
              setRestored(true);
              onChanged?.();
            })
        }
      />
      <WriteAlert error={write.error} />
    </>
  );
}
