import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { localToday } from "./local-today.js";
import { cardWords } from "../../shared/card-words.js";
import {
  OnboardingResponseSchema,
  OnboardingPlanCardResultSchema,
  OnboardingStateSchema,
  canBuildOnboardingPlanDirectly,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import {
  ArnoldCallError,
  HostCallError,
  useArnoldTool,
} from "../arnold-client.js";
import type { Profile, Wearable } from "../demo/model.js";
import { buildPlanDraft, watchedCall, type BuildCache } from "./plan-build.js";
import {
  askForArea,
  awaitsChat,
  buildHintOf,
  buildsOnStored,
  cardProfileOf,
  cardViewOf,
  directHintOf,
  freshnessOf,
  hasArea,
  isBuilding,
  mayReplace,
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
/** The direct build takes seconds: after this the card says it takes longer. */
export const BUILD_DIRECT_SLOW_MS = 15_000;
/** Longest wait for the direct build; then the card says so and stops. */
export const BUILD_DIRECT_DEADLINE_MS = 90_000;

/** Reports when the wait for the plan passes a mark; returns the stop. */
export function buildClock(
  onWaited: (waited: BuildWaited) => void,
  marks: readonly [number, number] = [BUILD_HINT_MS, BUILD_SLOW_MS],
) {
  const first = setTimeout(() => onWaited(1), marks[0]);
  const second = setTimeout(() => onWaited(2), marks[1]);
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

/** What the card says when something in the card itself broke. */
const CARD_BROKE =
  "In der Karte ist etwas schiefgegangen. Versuche es noch einmal. Hilft das nicht, öffne die Karte im Chat neu.";

/**
 * What the card says when a call failed, by what failed:
 * - Arnold refused: its own words (a refused confirmation is worded for
 *   ChatGPT and names tools, so the card words that one itself);
 * - Arnold's answer did not fit the contract: said as such;
 * - the host refused, ran out of time or lost the connection: that, with what
 *   to do (`build`: tap the button again);
 * - anything else is a fault in the card.
 */
export function setupErrorText(e: unknown, action?: "build"): string {
  if (e instanceof HostCallError) {
    if (action === "build" && e.kind === "timeout")
      return "Arnold hat nicht rechtzeitig geantwortet. Prüfe deine Verbindung und tippe noch einmal auf „Plan erstellen“.";
    return e.message;
  }
  if (!(e instanceof ArnoldCallError)) return CARD_BROKE;
  if (e.code === "PLAN_PROPOSAL_INVALID")
    return "Der Plan hat noch offene Punkte und lässt sich so nicht bestätigen. Ändere die genannte Einheit oder lass den Plan neu erstellen.";
  if (e.code === "CONTRACT_MISMATCH")
    return "Arnold hat in einer Form geantwortet, die diese Karte nicht versteht. Öffne die Karte im Chat neu und versuche es noch einmal.";
  // Revision numbers and the like are for the chat, not for the card.
  return cardWords(e.message);
}

/** A fault in the card (not a failed call) goes to the console, without data. */
function reportCardFault(e: unknown) {
  if (e instanceof ArnoldCallError || e instanceof HostCallError) return;
  const what = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  console.error(`[arnold] setup card: ${what.slice(0, 200)}`);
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
  // Whether `error` is the refusal of the plan build: it is said at the
  // button that asked for it, not in the box at the top of the card.
  const [buildFailed, setBuildFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const creating = useRef(false);
  const buildRequest = useRef<BuildCache>(null);
  // The wait for the card's own build call: it gives up after a while, and
  // "ask again" gives up the attempt in flight and starts the next.
  const watched = useRef(
    watchedCall("build_onboarding_plan", BUILD_DIRECT_DEADLINE_MS),
  );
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

  // Whatever arrives late (poll, tool answer, a toolOutput the host hands
  // over again) never replaces a newer state: the highest revision wins.
  const accept = useCallback((next: OnboardingState | null) => {
    if (!next || !mayReplace(confirmed.current, next)) return;
    confirmed.current = next;
    setState(next);
  }, []);

  // The host may hand over the opening result again (older or newer).
  const opened = useRef(initial);
  useEffect(() => {
    if (opened.current === initial) return;
    opened.current = initial;
    if (freshnessOf(confirmed.current, initial) > 0) accept(initial);
  }, [initial, accept]);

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
        reportCardFault(e);
        setBuildFailed(false);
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
      // While the plan is asked for, the answers are not changed under it.
      if (creating.current) return;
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
        setBuildFailed(false);
        return true;
      } catch (e) {
        reportCardFault(e);
        setBuildFailed(name === "plan");
        setError(setupErrorText(e, name === "plan" ? "build" : undefined));
        // A card behind the stored state (changed in the chat) would repeat
        // the same refused call for ever: show what is stored now. The same
        // after a refused plan: the host may have kept the stored state back
        // (no `_meta`), or the call may have stored a draft before it failed.
        if (
          name === "plan" ||
          (e instanceof ArnoldCallError && BEHIND.includes(e.code))
        )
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
    if (buildingDirect)
      return buildClock(setWaited, [
        BUILD_DIRECT_SLOW_MS,
        BUILD_DIRECT_DEADLINE_MS,
      ]);
    if (building) return buildClock(setWaited);
  }, [building, buildingDirect, asked]);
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
    /** The refusal of the last plan build, while it still stands. */
    buildError: buildFailed ? error : null,
    busy,
    building,
    buildingDirect,
    buildStarted: buildingDirect || state.plan_build_started === true,
    buildHint: buildingDirect
      ? directHintOf(waited)
      : buildHintOf(state.plan_build_started === true, waited),
    update,
    createPlan: async (rebuild = false) => {
      if (creating.current) return false;
      creating.current = true;
      let handOff = false;
      try {
        const ok = await run("plan", async () => {
          const result = await buildPlanDraft({
            state: confirmed.current,
            direct: canBuildOnboardingPlanDirectly(
              confirmed.current.session.profile,
              route,
            ),
            rebuild,
            cache: buildRequest,
            newRequestId: requestId,
            request: async () =>
              (await requestTool.call({ request_id: requestId() })).state,
            build: (args) =>
              watched.current.run(() => buildTool.callWithMeta(args)),
            read: () => readTool.call(),
            accept,
          });
          handOff = result.handOff;
          return result.state;
        });
        if (ok && handOff) void sendFollowUp(BUILD_SENTENCE);
        return ok;
      } finally {
        creating.current = false;
      }
    },
    /**
     * Starts the wait anew: Arnold's own call is given up and made again (with
     * the same request id, so nothing is built twice); in the chat way the
     * sentence is sent once more.
     */
    askAgain: () => {
      setWaited(0);
      setAsked((n) => n + 1);
      if (buildingDirect) return watched.current.abandon();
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
