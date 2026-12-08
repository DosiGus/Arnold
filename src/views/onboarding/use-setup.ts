import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localToday } from "./local-today.js";
import { cardWords } from "../../shared/card-words.js";
import {
  OnboardingResponseSchema,
  OnboardingPlanCardResultSchema,
  OnboardingPlanCardViewSchema,
  OnboardingStateSchema,
  canBuildOnboardingPlanDirectly,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import { ArnoldCallError, useArnoldTool } from "../arnold-client.js";
import type { Profile, Wearable } from "../demo/model.js";
import {
  askForArea,
  awaitsChat,
  buildHintOf,
  buildsOnStored,
  cardProfileOf,
  cardViewOf,
  hasArea,
  isBuilding,
  patchOf,
  signalsBuildStart,
  type BuildWaited,
  type CardProfile,
  withPlacement,
} from "../model/onboarding.js";

/** How often the card reads the state while ChatGPT builds the plan. */
export const BUILD_POLL_MS = 2500;
/** After this long without a start from ChatGPT the card says so. */
export const BUILD_HINT_MS = 20_000;
/** After this long ChatGPT, although started, is taking longer than usual. */
export const BUILD_SLOW_MS = 75_000;

/** Reports when the wait for the plan passes a mark; returns the stop. */
export function buildClock(onWaited: (waited: BuildWaited) => void) {
  const first = setTimeout(() => onWaited(1), BUILD_HINT_MS);
  const second = setTimeout(() => onWaited(2), BUILD_SLOW_MS);
  return () => {
    clearTimeout(first);
    clearTimeout(second);
  };
}

/** The sentence the "Plan erstellen" button sends to the chat. */
export const BUILD_SENTENCE =
  "Erstelle bitte den Trainingsplan aus meinen Angaben und zeige ihn in der Arnold-Plankarte.";

const requestId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `card-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * What the card says when a call failed. The server words a refused
 * confirmation for ChatGPT (it names tools), so the card words that one itself.
 */
export function setupErrorText(e: unknown): string {
  if (!(e instanceof ArnoldCallError))
    return "Das hat nicht geklappt. Bitte versuche es noch einmal.";
  if (e.code === "PLAN_PROPOSAL_INVALID")
    return "Der Plan hat noch offene Punkte und lässt sich so nicht bestätigen. Ändere die genannte Einheit oder lass den Plan neu erstellen.";
  // Revision numbers and the like are for the chat, not for the card.
  return cardWords(e.message);
}

/** Refusals that mean the card shows an older state than the server. */
const BEHIND = [
  "STALE_CONFIRMATION",
  "STALE_REVISION",
  "PLAN_PROPOSAL_REQUIRED",
  "INVALID_STATE_TRANSITION",
  "REVISION_CONFLICT",
];

const AREAS = ["strength", "run", "mobility", "morning"] as const;

const areaTaps = (taps: Partial<Profile>): Partial<Profile> =>
  Object.fromEntries(
    AREAS.filter((a) => taps[a] !== undefined).map((a) => [a, taps[a]]),
  );

/**
 * The setup card's state against Arnold's onboarding service.
 *
 * Local first: every tap shows at once, the server stays the source of truth
 * and its stored state replaces the local copy. Taps of one burst are sent as
 * one `update_onboarding_profile` patch; saves run one after another, and a
 * failed save rolls back to the last stored state. The plan is built by
 * ChatGPT: the button asks Arnold for a proposal, sends a chat sentence and
 * reads the state until the proposal is there.
 */
export function useSetup(
  initial: OnboardingState,
  sendFollowUp: (sentence: string) => unknown,
  /** `planner_route` of the opening result; absent (old server) means v1. */
  route: "v1" | "v2" = "v1",
  openingError?: string,
) {
  const [state, setState] = useState(initial);
  const confirmed = useRef(initial);
  // Taps not yet stored, shown on top of the stored state.
  const [local, setLocal] = useState<Partial<Profile>>({});
  const pending = useRef<Partial<Profile>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const [error, setError] = useState<string | null>(openingError ?? null);
  const [busy, setBusy] = useState<string | null>(null);
  const creating = useRef(false);
  const buildRequest = useRef<{
    profileRevision: number;
    args: { request_id: string; expected_revision: number; rebuild: boolean };
  } | null>(null);
  const [wearable, setWearable] = useState<Wearable>(
    initial.session.status === "COMPLETED" ? "later" : "open",
  );
  const [waited, setWaited] = useState<BuildWaited>(0);
  // Counts "ask again": each one starts the wait anew.
  const [asked, setAsked] = useState(0);

  const updateTool = useArnoldTool(
    "update_onboarding_profile",
    OnboardingResponseSchema,
  );
  const readTool = useArnoldTool("get_onboarding_state", OnboardingStateSchema);
  const requestTool = useArnoldTool(
    "request_onboarding_plan",
    OnboardingResponseSchema,
  );
  const buildTool = useArnoldTool(
    "build_onboarding_plan",
    OnboardingPlanCardResultSchema,
  );
  const confirmTool = useArnoldTool(
    "confirm_onboarding_plan",
    OnboardingResponseSchema,
  );
  const reviseTool = useArnoldTool(
    "revise_onboarding_plan",
    OnboardingResponseSchema,
  );
  const finishTool = useArnoldTool(
    "finish_arnold_setup",
    OnboardingResponseSchema,
  );

  const accept = useCallback((next: OnboardingState | null) => {
    if (!next) return;
    confirmed.current = next;
    setState(next);
  }, []);

  const flush = useCallback(() => {
    const send = async () => {
      // Keep queued taps visible until this save is actually sent.
      const taps = pending.current;
      pending.current = {};
      const stored = cardProfileOf(confirmed.current.session.profile);
      // With every area unticked there is nothing to store yet: keep those
      // taps, so the next tick starts from what the card shows.
      const waiting = hasArea({ ...stored, ...taps }) ? {} : areaTaps(taps);
      try {
        // A failed read saves nothing, like a failed save.
        if (buildsOnStored(taps)) accept(await readTool.call());
        const patch = patchOf(confirmed.current.session.profile, taps);
        if (!patch) return true;
        const res = await updateTool.call({
          request_id: requestId(),
          profile: patch,
        });
        accept(res.state);
        setError(null);
        return true;
      } catch (e) {
        setError(`${setupErrorText(e)} Das wurde nicht gespeichert.`);
        return false;
      } finally {
        pending.current = { ...waiting, ...pending.current };
        // Shown taps are what is stored now, plus taps made meanwhile.
        setLocal({ ...pending.current });
      }
    };
    queue.current = queue.current.then(send, send);
    return queue.current;
  }, [updateTool, readTool, accept]);

  // The running weekdays: kept here for the placement and stored with the
  // run answer (`training.run.weekdays`, 05.12.2026).
  const [runDays, setRunDays] = useState<CardProfile["runDays"]>();
  const runDaysRef = useRef(runDays);

  const update = useCallback(
    (all: Partial<CardProfile>) => {
      const { runDays: days, ...rest } = all;
      const picked: Partial<CardProfile> = days
        ? { ...rest, runDays: days }
        : rest;
      if (days) {
        setRunDays(days);
        runDaysRef.current = days;
      }
      // The placement follows both day lists: when the strength days or the
      // areas change after the runs were picked, it is derived again.
      const now = {
        ...cardProfileOf(confirmed.current.session.profile),
        ...pending.current,
        ...picked,
      };
      const change = withPlacement(picked, now, runDaysRef.current);
      setLocal((l) => ({ ...l, ...change }));
      pending.current = { ...pending.current, ...change };
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 350);
    },
    [flush],
  );

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  const run = useCallback(
    async (name: string, call: () => Promise<OnboardingState | null>) => {
      setBusy(name);
      try {
        if (timer.current) clearTimeout(timer.current);
        if (!(await flush())) return false;
        accept(await call());
        setError(null);
        return true;
      } catch (e) {
        setError(setupErrorText(e));
        // A card behind the stored state (changed in the chat) would repeat
        // the same refused call for ever: show what is stored now.
        if (e instanceof ArnoldCallError && BEHIND.includes(e.code))
          await readTool
            .call()
            .then(accept)
            .catch(() => undefined);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [flush, accept, readTool],
  );

  // While the plan comes from the chat (built by ChatGPT, or the user's own
  // plan being sent there), read the state until it is there.
  const direct = canBuildOnboardingPlanDirectly(state.session.profile, route);
  const buildingDirect = direct && busy === "plan";
  const building = buildingDirect || (isBuilding(state) && !(direct && error));
  // Set by the card while it expects the plan to change from the chat.
  const [another, watch] = useState(false);
  const waiting =
    (awaitsChat(state) && !(direct && (buildingDirect || error))) || another;
  const { call: read } = readTool;
  // Its own effect: the polls must not move the start of the wait.
  useEffect(() => {
    setWaited(0);
    if (building) return buildClock(setWaited);
  }, [building, asked]);
  useEffect(() => {
    if (!waiting) return;
    const id = setInterval(() => {
      read()
        .then((next) => {
          if (
            another ||
            !awaitsChat(next) ||
            signalsBuildStart(confirmed.current, next)
          )
            accept(next);
        })
        .catch(() => undefined);
    }, BUILD_POLL_MS);
    return () => clearInterval(id);
  }, [waiting, another, read, accept]);

  const view = useMemo(() => {
    const v = cardViewOf(state, wearable, localToday(), route);
    // Taps not stored yet are shown at once; the server's answer replaces them.
    const profile = Object.keys(local).length
      ? {
          ...cardProfileOf(state.session.profile),
          ...(route === "v2" ? { v2: true } : {}),
          ...local,
        }
      : v.profile;
    return askForArea({
      ...v,
      profile: runDays ? { ...profile, runDays } : profile,
    });
  }, [state, wearable, local, runDays, route]);

  return {
    watch,
    /** Reads the stored state again (after an edit of the proposal). */
    reload: useCallback(async () => accept(await read()), [read, accept]),
    view,
    state,
    error,
    busy,
    building,
    buildingDirect,
    buildStarted: buildingDirect || state.plan_build_started === true,
    buildHint: buildingDirect
      ? null
      : buildHintOf(state.plan_build_started === true, waited),
    update,
    createPlan: async (rebuild = false) => {
      if (creating.current) return false;
      creating.current = true;
      let handOff = false;
      try {
        const ok = await run("plan", async () => {
          const current = confirmed.current.session;
          if (!canBuildOnboardingPlanDirectly(current.profile, route)) {
            handOff = true;
            const res = await requestTool.call({ request_id: requestId() });
            return res.state;
          }
          const cached = buildRequest.current;
          const args =
            cached?.profileRevision === current.profile.revision &&
            cached.args.rebuild === rebuild
              ? cached.args
              : {
                  request_id: requestId(),
                  expected_revision: current.revision,
                  rebuild,
                };
          buildRequest.current = {
            profileRevision: current.profile.revision,
            args,
          };
          const { data, arnold } = await buildTool.callWithMeta(args);
          const view = OnboardingPlanCardViewSchema.safeParse(
            arnold.onboarding_view,
          );
          if (data.status !== "retry" || arnold.code === "REVISION_CONFLICT")
            buildRequest.current = null;
          if (data.status !== "draft_ready") {
            if (view.success) accept(view.data.state);
            throw new ArnoldCallError(
              "build_onboarding_plan",
              "PLAN_BUILD",
              data.message,
            );
          }
          // If the host stripped the metadata, load the already saved draft.
          return view.success ? view.data.state : await readTool.call();
        });
        if (ok && handOff) void sendFollowUp(BUILD_SENTENCE);
        return ok;
      } finally {
        creating.current = false;
      }
    },
    /** Nudges the chat again and starts the wait anew. */
    askAgain: () => {
      setWaited(0);
      setAsked((n) => n + 1);
      void sendFollowUp(BUILD_SENTENCE);
    },
    confirmPlan: () =>
      run("confirm", async () => {
        const plan = confirmed.current.plan;
        if (!plan)
          throw new ArnoldCallError("confirm", "NO_PLAN", "Kein Plan.");
        const res = await confirmTool.call({
          request_id: requestId(),
          finish_later: true,
          confirmation: {
            plan_version_id: plan.plan_version_id,
            row_revision: plan.row_revision,
            confirmed: true,
          },
        });
        return res.state;
      }),
    /** Completes a setup whose confirmation is stored but not yet finished. */
    finish: () =>
      run("finish", async () => {
        if (confirmed.current.session.status === "COMPLETED")
          return confirmed.current;
        const res = await finishTool.call({ request_id: requestId() });
        return res.state;
      }),
    chooseWearable: (choice: Wearable) => setWearable(choice),
    /** Back from the watch step: the confirmed plan returns to review. */
    revise: () =>
      run("revise", async () => {
        const res = await reviseTool.call({ request_id: requestId() });
        setWearable("open");
        return res.state;
      }),
  };
}
