import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BODY_CONSENT_TEXT_VERSION } from "../../shared/body-consent.js";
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
import type { Wearable } from "../demo/model.js";
import { buildPlanDraft, watchedCall, type BuildCache } from "./plan-build.js";
import {
  askForArea,
  awaitsChat,
  buildHintOf,
  cardProfileOf,
  derivedDaysOf,
  cardViewOf,
  directHintOf,
  freshnessOf,
  isBuilding,
  mayReplace,
  signalsBuildStart,
  type BuildWaited,
} from "../model/onboarding.js";
import { tapSaves, type Taps } from "../model/setup-taps.js";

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

/** Not more often than this does a card read again because it is looked at. */
export const LOOKED_AT_MS = 5000;

/**
 * Calls back when the card comes back into view: scrolled to, or its tab
 * brought to the front. Returns the stop.
 */
export function onLookedAt(
  read: () => void,
  now: () => number = Date.now,
): () => void {
  if (typeof document === "undefined") return () => undefined;
  let last = now();
  const look = () => {
    if (document.visibilityState === "hidden") return;
    if (now() - last < LOOKED_AT_MS) return;
    last = now();
    read();
  };
  document.addEventListener("visibilitychange", look);
  window.addEventListener("focus", look);
  const seen =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) look();
        });
  seen?.observe(document.documentElement);
  return () => {
    document.removeEventListener("visibilitychange", look);
    window.removeEventListener("focus", look);
    seen?.disconnect();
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
 * - Arnold refused: its own words (a refused proposal is worded for ChatGPT
 *   and names tools, so the card words that one itself);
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
  // A refused confirmation says why in plain words; any other refused
  // proposal is worded for ChatGPT.
  if (
    e.code === "PLAN_PROPOSAL_INVALID" &&
    !e.message.startsWith("Der Plan lässt sich so nicht bestätigen.")
  )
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

/**
 * A save the host lost on the way is sent once more: with the same request id
 * Arnold stores it only once. A refusal of Arnold's is final.
 */
export async function onceMore<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (e) {
    if (!(e instanceof HostCallError)) throw e;
    return call();
  }
}

/**
 * The setup card's state against Arnold's onboarding service.
 *
 * Local first: every tap shows at once, the server stays the source of truth
 * and its stored state replaces the local copy. Taps of one burst are sent as
 * one `update_onboarding_profile` patch; saves run one after another (`tapSaves`),
 * and a failed save rolls back to the last stored state. The plan is built by
 * ChatGPT: the button asks Arnold for a proposal, sends a chat sentence and
 * reads the state until the proposal is there.
 */
export function useSetup(
  initial: OnboardingState,
  sendFollowUp: (sentence: string) => unknown,
  openingError?: string,
) {
  const [state, setState] = useState(initial);
  const confirmed = useRef(initial);
  // Taps not yet stored, shown on top of the stored state.
  const [local, setLocal] = useState<Taps>({});
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [error, setError] = useState<string | null>(openingError ?? null);
  // The action `error` belongs to: a refused build or confirmation is said
  // at the button that asked for it, not in the box at the top of the card.
  const [failed, setFailed] = useState<string | null>(null);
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
  const consentTool = useArnoldTool(
    "set_body_data_consent",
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

  // A chat shows its old cards with the result they once got: read what is
  // stored now, so a finished setup does not stand there as an open step.
  const { call: readNow } = readTool;
  useEffect(() => {
    readNow()
      .then(accept)
      .catch(() => undefined);
  }, [readNow, accept]);

  // A chat keeps its older cards open: whenever this one is looked at again
  // it shows the stored plan, so no replaced proposal waits there with
  // "Plan bestätigen" (live test 27.12.2026).
  useEffect(
    () =>
      onLookedAt(() => {
        if (confirmed.current.session.status === "COMPLETED") return;
        readNow()
          .then(accept)
          .catch(() => undefined);
      }),
    [readNow, accept],
  );

  // Made once: the calls of a tool and `accept` keep their identity.
  const [taps] = useState(() =>
    tapSaves({
      stored: () => confirmed.current.session.profile,
      read: async () => accept(await onceMore(() => readTool.call())),
      save: async (profile) => {
        const args = { request_id: requestId(), profile };
        accept((await onceMore(() => updateTool.call(args))).state);
      },
      show: setLocal,
      saved: () => setError(null),
      failed: (e) => {
        reportCardFault(e);
        setFailed(null);
        setError(`${setupErrorText(e)} Das wurde nicht gespeichert.`);
      },
    }),
  );
  const { flush } = taps;

  const update = useCallback(
    (all: Taps) => {
      // While the plan is asked for, the answers are not changed under it.
      if (creating.current) return;
      taps.add(all);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => void flush(), 350);
    },
    [taps, flush],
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
        if (!(await flush())) {
          // The tap that could not be stored also stopped the confirmation.
          if (name === "confirm") setFailed(name);
          return false;
        }
        accept(await call());
        setError(null);
        setFailed(null);
        return true;
      } catch (e) {
        reportCardFault(e);
        setFailed(name);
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
  const direct = canBuildOnboardingPlanDirectly(state.session.profile);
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
    const v = cardViewOf(state, wearable, localToday());
    // Taps not stored yet are shown at once; the server's answer replaces them.
    const profile = Object.keys(local).length
      ? {
          ...cardProfileOf(state.session.profile),
          ...local,
        }
      : v.profile;
    // The days in total follow from the taps at once, not only once stored.
    const days = Object.keys(local).length ? derivedDaysOf(profile) : null;
    return askForArea({
      ...v,
      // The tap on the start page moves on at once; the save follows it.
      phase: v.phase === "welcome" && local.path ? "profile" : v.phase,
      profile: days === null ? profile : { ...profile, days },
    });
  }, [state, wearable, local]);

  return {
    watch,
    /** Reads the stored state again (after an edit of the proposal). */
    reload: useCallback(async () => accept(await read()), [read, accept]),
    view,
    state,
    error,
    /** The refusal of the last plan build, while it still stands. */
    buildError: failed === "plan" ? error : null,
    /** The refusal of the last consent, while it still stands. */
    consentError: failed === "consent" ? error : null,
    /** The refusal of the last confirmation, while it still stands. */
    confirmError: failed === "confirm" ? error : null,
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
    /** The user's click under the consent text for body data. */
    giveBodyConsent: () =>
      run("consent", async () => {
        const args = {
          request_id: requestId(),
          granted: true,
          text_version: BODY_CONSENT_TEXT_VERSION,
        };
        return (await onceMore(() => consentTool.call(args))).state;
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
