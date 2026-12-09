/**
 * How the setup card asks for a plan draft, without React so it can be tested
 * on its own: the direct way (Arnold builds and stores the draft in one call)
 * and the way through the chat (ChatGPT builds it), and the wait for the
 * direct call, which neither hangs for ever nor starts a second build.
 */
import {
  OnboardingPlanCardViewSchema,
  type OnboardingState,
} from "../../shared/onboarding-contract.js";
import { ArnoldCallError, HostCallError } from "../arnold-client.js";

export type BuildArgs = {
  request_id: string;
  expected_revision: number;
  rebuild: boolean;
};

/** The arguments of the last direct call, kept so a retry reuses its id. */
export type BuildCache = { profileRevision: number; args: BuildArgs } | null;

export type BuildIO = {
  /** The stored state the call goes against. */
  state: OnboardingState;
  /** Whether Arnold may build the draft itself (`canBuildOnboardingPlanDirectly`). */
  direct: boolean;
  /** The user asked for a new draft explicitly (also without a draft yet). */
  rebuild: boolean;
  cache: { current: BuildCache };
  newRequestId: () => string;
  /** The way through the chat: marks the setup as waiting for ChatGPT. */
  request: () => Promise<OnboardingState | null>;
  /** `build_onboarding_plan`: result and the answer's `_meta.arnold`. */
  build: (args: BuildArgs) => Promise<{
    data: { status: string; message: string };
    arnold: Record<string, unknown>;
  }>;
  read: () => Promise<OnboardingState>;
  /** Takes over a state the card has to show even though the call failed. */
  accept: (state: OnboardingState) => void;
};

/**
 * Asks for the draft. `handOff` is true when ChatGPT has to build it: the card
 * then sends its sentence to the chat. A refusal (`blocked`, `retry`) throws
 * with the server's own words.
 */
export async function buildPlanDraft(
  io: BuildIO,
): Promise<{ state: OnboardingState | null; handOff: boolean }> {
  const viaChat = async () => ({
    state: await io.request(),
    handOff: true,
  });
  if (!io.direct) return viaChat();
  const { session } = io.state;
  // With a draft there, "create" means a new one: without `rebuild` the
  // server hands back the stored draft when the answers have not changed.
  const rebuild = io.rebuild || io.state.plan !== null;
  const cached = io.cache.current;
  const args =
    cached?.profileRevision === session.profile.revision &&
    cached.args.rebuild === rebuild
      ? cached.args
      : {
          request_id: io.newRequestId(),
          expected_revision: session.revision,
          rebuild,
        };
  io.cache.current = { profileRevision: session.profile.revision, args };
  const { data, arnold } = await io.build(args);
  const view = OnboardingPlanCardViewSchema.safeParse(arnold.onboarding_view);
  // A retry keeps its request id; every other answer is final.
  if (data.status !== "retry" || arnold.code === "REVISION_CONFLICT")
    io.cache.current = null;
  // The server wants this one built in the chat after all.
  if (data.status === "needs_chat") return viaChat();
  if (data.status !== "draft_ready") {
    if (view.success) io.accept(view.data.state);
    throw new ArnoldCallError(
      "build_onboarding_plan",
      "PLAN_BUILD",
      data.message,
    );
  }
  // If the host stripped the metadata, load the already saved draft.
  return {
    state: view.success ? view.data.state : await io.read(),
    handOff: false,
  };
}

/** The user stopped waiting for the call in flight and asked again. */
export class BuildAbandoned extends Error {
  constructor() {
    super("abandoned");
    this.name = "BuildAbandoned";
  }
}

/**
 * Waits for `call`, but not longer than `ms` (then a timeout the user is told
 * about) and not past `signal` (then {@link BuildAbandoned}). The call itself
 * cannot be cancelled; its late answer is dropped.
 */
export function raceWait<T>(
  tool: string,
  call: Promise<T>,
  ms: number,
  signal: AbortSignal,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      done();
      reject(new BuildAbandoned());
    };
    const timer = setTimeout(() => {
      done();
      reject(new HostCallError(tool, "timeout", new Error("deadline")));
    }, ms);
    if (signal.aborted) return onAbort();
    signal.addEventListener("abort", onAbort);
    call.then(
      (v) => {
        done();
        resolve(v);
      },
      (e: unknown) => {
        done();
        reject(e);
      },
    );
  });
}

/**
 * One call with a deadline per attempt. `abandon` gives up the attempt in
 * flight; the next one starts at once (with the same arguments, so the server
 * knows the request id) and the late answer of the first is ignored.
 */
export function watchedCall(tool: string, ms: number) {
  let current: AbortController | null = null;
  return {
    abandon: () => current?.abort(),
    run<T>(start: () => Promise<T>): Promise<T> {
      const attempt = async (): Promise<T> => {
        const ctl = new AbortController();
        current = ctl;
        try {
          return await raceWait(tool, start(), ms, ctl.signal);
        } catch (e) {
          if (e instanceof BuildAbandoned) return attempt();
          throw e;
        } finally {
          if (current === ctl) current = null;
        }
      };
      return attempt();
    },
  };
}
