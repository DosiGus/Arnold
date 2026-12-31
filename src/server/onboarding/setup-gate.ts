/**
 * Onboarding first: the tracker stays closed until an account is set up.
 *
 * A new user who says "zeig mir mein Training" or "ich will loslegen" must land
 * in the onboarding, not in an empty dashboard. ChatGPT decides which tool it
 * calls, so this cannot be a redirect; instead every tracker tool answers a
 * not-yet-set-up account with `SETUP_REQUIRED` and names the tool to call.
 * The server instructions and the onboarding tool description say the same,
 * so the model usually opens the onboarding before it ever gets here.
 *
 * Plan tools are deliberately *not* gated: the onboarding's own plan editor
 * uses them on the draft. Neither is `find_exercises`: it reads the catalog
 * only, and the chat needs it for exercise wishes and goals during the setup.
 * Onboarding and account tools are never gated.
 * Deployments without a verified account (fixture) report
 * "set up" and are unaffected; see `OnboardingService.setupRequired`.
 */
import type { McpServer } from "@modelcontextprotocol/server";
import { BODY_CONSENT_REQUIRED_DE } from "../../shared/body-consent.js";
import { failureText } from "../../shared/write-recovery.js";
import type { OnboardingService } from "./service.js";

/** Tools that show or write training data and need a set-up account. */
export const SETUP_GATED_TOOLS: ReadonlySet<string> = new Set([
  "show_arnold_dashboard",
  "get_arnold_dashboard",
  "get_arnold_workouts",
  "get_arnold_exercise_progress",
  "get_next_workout",
  "get_workout",
  "start_workout",
  "log_workout_sets",
  "update_set",
  "void_set",
  "complete_workout",
  "cancel_workout",
  "log_workout",
  "rate_workout",
  "mark_recap_seen",
  "decline_training_offer",
  "void_workout",
  "create_exercise",
  "create_training_goal",
  "update_training_goal",
  "archive_training_goal",
  "log_body_weight",
  "void_body_weight",
]);

/**
 * Open during the setup, but the training itself: with a confirmed plan the
 * first of these calls finishes the setup as the gated ones do (for a caller
 * who may activate a plan), so "zeig mir
 * meinen Plan" never answers with a plan that still waits. They never refuse.
 */
export const SETUP_SETTLING_TOOLS: ReadonlySet<string> = new Set([
  "get_training_plan",
  "list_training_plans",
  "create_training_plan",
  "create_plan_version",
  "create_plan_adjustment",
  "get_plan_card",
  "get_run_week",
  "get_run_profile",
  "show_arnold_run",
  "get_mobility_overview",
  "show_arnold_mobility",
]);

export const SETUP_REQUIRED_TEXT =
  "SETUP_REQUIRED: Arnold ist für dieses Konto noch nicht eingerichtet. Zuerst show_arnold_onboarding aufrufen: Der Nutzer wählt dort, ob Arnold seinen Plan erstellt oder er seinen eigenen übernimmt. Danach stehen Trainingsüberblick und Training zur Verfügung.";

/**
 * The plan is confirmed, but this caller could not finish the setup: its
 * token lacks arnold.plan, or the confirmed plan was changed since.
 */
export const SETUP_AWAITS_FINISH_TEXT =
  "SETUP_REQUIRED: Der Plan ist bestätigt, aber die Einrichtung ist noch nicht abgeschlossen. Sie geht in Arnold im Chat zu Ende: show_arnold_onboarding aufrufen und dort abschließen. Mit diesem Aufruf wurde nichts aktiviert. Danach stehen Trainingsüberblick und Training zur Verfügung.";

/** A goal named during the setup is kept with the answers (`added_goals`). */
export const GOAL_DURING_SETUP_TEXT =
  "SETUP_REQUIRED: Die Einrichtung läuft noch, deshalb wurde das Ziel nicht angelegt. Es jetzt mit update_onboarding_profile in training.added_goals speichern (bereits gemerkte Ziele mitschicken); Arnold legt es beim Abschluss der Einrichtung an. Dem Nutzer sagen, dass das Ziel vorgemerkt ist.";

/** Calls that would store body weight, which needs the user's consent. */
const storesBodyWeight = (name: string, input: unknown) =>
  name === "log_body_weight" ||
  (name === "create_training_goal" &&
    (input as { kind?: unknown } | undefined)?.kind === "body_weight");

type RegisterTool = (
  name: string,
  config: Record<string, unknown>,
  handler: (...args: unknown[]) => unknown,
) => unknown;

/**
 * Patches `registerTool` so gated tools check the setup first.
 *
 * Applied after the auth guard, so the check runs inside the verified user
 * context and an unauthenticated call is still refused by the guard first.
 */
export function gateUntilSetUp(
  server: McpServer,
  onboarding: OnboardingService,
  context?: unknown,
): McpServer {
  const original = server.registerTool.bind(server) as unknown as RegisterTool;
  const patched: RegisterTool = (name, config, handler) => {
    if (SETUP_SETTLING_TOOLS.has(name))
      return original(name, config, async (...args: unknown[]) => {
        await onboarding.settleConfirmedSetup(context);
        return handler(...args);
      });
    if (!SETUP_GATED_TOOLS.has(name)) return original(name, config, handler);
    const gated = async (...args: unknown[]) => {
      if (await onboarding.setupRequired(context))
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text:
                name === "create_training_goal"
                  ? GOAL_DURING_SETUP_TEXT
                  : (await onboarding.setupAwaitsFinish(context))
                    ? SETUP_AWAITS_FINISH_TEXT
                    : SETUP_REQUIRED_TEXT,
            },
          ],
          _meta: {
            arnold: {
              code: "SETUP_REQUIRED",
              retryable: false,
              recovery: "finish_setup",
            },
          },
        };
      if (
        storesBodyWeight(name, args[0]) &&
        !(await onboarding.bodyDataAllowed(context))
      )
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: failureText(
                "BODY_CONSENT_REQUIRED",
                `${BODY_CONSENT_REQUIRED_DE} Es wurde nichts gespeichert.`,
                "none",
              ),
            },
          ],
          _meta: {
            arnold: {
              code: "BODY_CONSENT_REQUIRED",
              retryable: false,
              recovery: "none",
            },
          },
        };
      return handler(...args);
    };
    return original(name, config, gated);
  };
  Object.defineProperty(server, "registerTool", {
    value: patched,
    configurable: true,
    writable: true,
  });
  return server;
}
