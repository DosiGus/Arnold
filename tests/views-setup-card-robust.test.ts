/**
 * Findings of the product testers about the setup card (H1-H4, K1, M3, M4):
 * a late answer never replaces a newer state, a refusal is said in words, the
 * card asks for a new draft when the user asks for one, and the wait for
 * Arnold's own build ends. Synthetic data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ONBOARDING_SCHEMA_VERSION,
  type OnboardingState,
} from "../src/shared/onboarding-contract";
import {
  ArnoldCallError,
  HostCallError,
  callHost,
  hostFailureOf,
} from "../src/views/arnold-client";
import {
  directHintOf,
  editedSinceProposal,
  freshnessOf,
  mayReplace,
} from "../src/views/model/onboarding";
import {
  buildPlanDraft,
  watchedCall,
  type BuildArgs,
  type BuildCache,
  type BuildIO,
} from "../src/views/onboarding/plan-build";
import {
  editErrorText,
  serverReason,
} from "../src/views/onboarding/use-plan-edit";
import { setupErrorText } from "../src/views/onboarding/use-setup";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const moveFirstSession = async (
  c: Awaited<ReturnType<typeof proposedPlan>>,
  day: number,
) => {
  const [first] = (await c.state()).plan!.sessions;
  const res = await c.edit([
    {
      type: "set_session_weekday",
      session_id: first!.session_id,
      preferred_weekday: day,
    },
  ]);
  expect(res.ok, JSON.stringify(res.error)).toBe(true);
  return c.state();
};

describe("H1/H2: a late answer never replaces a newer state", () => {
  it("ranks by the draft's revision, then the session's", async () => {
    const c = await proposedPlan(STRENGTH);
    const before = await c.state();
    const after = await moveFirstSession(c, 6);
    expect(after.plan!.row_revision).toBeGreaterThan(before.plan!.row_revision);
    // The poll read before the edit arrives after it: refused.
    expect(freshnessOf(after, before)).toBe(-1);
    expect(mayReplace(after, before)).toBe(false);
    expect(freshnessOf(before, after)).toBe(1);
    expect(mayReplace(before, after)).toBe(true);
    // The same state again is no step back.
    expect(freshnessOf(after, after)).toBe(0);
    expect(mayReplace(after, { ...after })).toBe(true);
  });

  it("lets the session's revision decide before the draft's", async () => {
    const c = await proposedPlan(STRENGTH);
    const shown = await moveFirstSession(c, 6);
    const rebuilt: OnboardingState = {
      ...shown,
      session: { ...shown.session, revision: shown.session.revision + 1 },
      // A rebuilt draft starts again at a low row revision.
      plan: { ...shown.plan!, row_revision: 1 },
    };
    expect(mayReplace(shown, rebuilt)).toBe(true);
    expect(mayReplace(rebuilt, shown)).toBe(false);
  });

  it("takes the newer of two draft versions at the same revision", async () => {
    const c = await proposedPlan(STRENGTH);
    const a = await c.state();
    const b: OnboardingState = {
      ...a,
      plan: {
        ...a.plan!,
        plan_version_id: "pv_other",
        created_at_utc: "2099-01-01T00:00:00Z",
      },
    };
    expect(mayReplace(a, b)).toBe(true);
    expect(mayReplace(b, a)).toBe(false);
  });

  it("keeps the lock 'Noch nicht bestätigbar' with the newer state", async () => {
    const c = await proposedPlan(STRENGTH);
    const before = await c.state();
    const locked = { ...(await moveFirstSession(c, 6)) };
    // What the card keeps shown: the state with the block, not the old one.
    let shown = locked;
    const accept = (next: OnboardingState) => {
      if (mayReplace(shown, next)) shown = next;
    };
    accept(before);
    expect(shown).toBe(locked);
  });
});

describe("M3: one notice, not two", () => {
  it("counts own edits only while the answers are the same", async () => {
    const c = await proposedPlan(STRENGTH);
    expect(editedSinceProposal(await c.state())).toBe(false);
    const edited = await moveFirstSession(c, 6);
    expect(editedSinceProposal(edited)).toBe(true);
    // Changed answers: "Deine Angaben haben sich geändert" says it already.
    expect(editedSinceProposal({ ...edited, plan_outdated: true })).toBe(false);
  });
});

describe("K1: every failure gets its own words", () => {
  it("names a timeout and what to do", () => {
    const e = new HostCallError("build_onboarding_plan", "timeout", "x");
    expect(setupErrorText(e, "build")).toBe(
      "Arnold hat nicht rechtzeitig geantwortet. Prüfe deine Verbindung und tippe noch einmal auf „Plan erstellen“.",
    );
    expect(setupErrorText(e)).toMatch(/nicht rechtzeitig geantwortet/);
  });

  it("names a lost connection and an unknown host failure", () => {
    expect(setupErrorText(new HostCallError("x", "connection", "x"))).toMatch(
      /Verbindung zu Arnold ist abgebrochen/,
    );
    expect(setupErrorText(new HostCallError("x", "unknown", "x"))).toMatch(
      /woran es lag/,
    );
  });

  it("says a fault in the card as such, and a wrong format as such", () => {
    expect(setupErrorText(new TypeError("x is undefined"))).toMatch(
      /In der Karte ist etwas schiefgegangen/,
    );
    expect(
      setupErrorText(
        new ArnoldCallError("x", "CONTRACT_MISMATCH", "Antwort passt nicht"),
      ),
    ).toMatch(/in einer Form geantwortet, die diese Karte nicht versteht/);
  });

  it("shows the server's own words for a refusal", () => {
    expect(
      setupErrorText(
        new ArnoldCallError(
          "build_onboarding_plan",
          "PLAN_BUILD",
          "Für diese Angaben fehlt ein Ruhetag. Ändere die Trainingstage.",
        ),
      ),
    ).toBe("Für diese Angaben fehlt ein Ruhetag. Ändere die Trainingstage.");
  });

  it("sorts what the host throws", () => {
    expect(
      hostFailureOf(new Error("MCP error -32001: Request timed out")),
    ).toBe("timeout");
    expect(hostFailureOf(new TypeError("Failed to fetch"))).toBe("connection");
    expect(hostFailureOf(new Error("Connection closed"))).toBe("connection");
    expect(hostFailureOf(new RangeError("weird"))).toBe("unknown");
    expect(hostFailureOf("plain string")).toBe("unknown");
  });

  describe("what the host throws becomes a HostCallError and is logged", () => {
    let log: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      log = vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => log.mockRestore());

    it("without the arguments of the call", async () => {
      const failed = callHost("build_onboarding_plan", () =>
        Promise.reject(new Error("Request timed out")),
      );
      await expect(failed).rejects.toMatchObject({
        name: "HostCallError",
        kind: "timeout",
        tool: "build_onboarding_plan",
      });
      expect(log).toHaveBeenCalledTimes(1);
      const line = String(log.mock.calls[0]![0]);
      expect(line).toContain("[arnold] build_onboarding_plan failed (timeout)");
    });

    it("passes a HostCallError on once", async () => {
      const own = new HostCallError("x", "unknown", "x");
      await expect(callHost("x", () => Promise.reject(own))).rejects.toBe(own);
      expect(log).not.toHaveBeenCalled();
    });
  });
});

describe("H3: a refused edit says why", () => {
  it("takes the server's sentence for a refusal without a rule", () => {
    const refused = new ArnoldCallError(
      "update_plan_draft",
      "VALIDATION_ERROR",
      "An diesem Tag liegt schon eine andere Einheit.",
    );
    expect(editErrorText(refused)).toBe(
      "An diesem Tag liegt schon eine andere Einheit.",
    );
    const other = new ArnoldCallError(
      "update_plan_draft",
      "PLAN_DAY_TAKEN",
      "Dieser Tag ist belegt",
    );
    expect(editErrorText(other)).toBe("Dieser Tag ist belegt.");
  });

  it("never shows tool names, codes or revisions", () => {
    for (const text of [
      "Wochentag mit set_session_weekday ändern.",
      "Revision 4 passt nicht zu 5.",
      "kurz",
    ])
      expect(
        serverReason(new ArnoldCallError("x", "VALIDATION_ERROR", text)),
      ).toBeNull();
    expect(
      editErrorText(new ArnoldCallError("x", "VALIDATION_ERROR", "set_x_y")),
    ).toBe("Diese Änderung passt so nicht in den Plan.");
  });

  it("names a lost connection in an edit", () => {
    expect(editErrorText(new HostCallError("x", "connection", "x"))).toMatch(
      /Verbindung zu Arnold/,
    );
  });
});

/* ---------------------------------------------------- the draft's request */

const view = (state: OnboardingState) => ({
  onboarding_contract: state.onboarding_contract,
  state,
  resumed: false,
  source: {
    label: "Test",
    description: "Test",
    schema_version: ONBOARDING_SCHEMA_VERSION,
  },
});

function fakeIO(
  state: OnboardingState,
  over: Partial<BuildIO> & {
    answer?: (args: BuildArgs) => ReturnType<BuildIO["build"]>;
  } = {},
) {
  const calls = { build: [] as BuildArgs[], request: 0, read: 0 };
  const accepted: OnboardingState[] = [];
  let n = 0;
  const cache: { current: BuildCache } = { current: null };
  const io: BuildIO = {
    state,
    direct: true,
    rebuild: false,
    cache,
    newRequestId: () => `req-${++n}`,
    request: async () => {
      calls.request += 1;
      return state;
    },
    build: async (args) => {
      calls.build.push(args);
      return over.answer
        ? over.answer(args)
        : {
            data: { status: "draft_ready", message: "ok" },
            arnold: { onboarding_view: view(state) },
          };
    },
    read: async () => {
      calls.read += 1;
      return state;
    },
    accept: (s) => void accepted.push(s),
    ...over,
  };
  return { io, calls, accepted, cache };
}

describe("M4: 'Trainingsplan erstellen' builds a new draft", () => {
  it("asks for a rebuild when a draft exists, also from the answers", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    expect(state.plan).not.toBeNull();
    const { io, calls } = fakeIO(state);
    const res = await buildPlanDraft(io);
    expect(calls.build).toHaveLength(1);
    // Without it the server hands back the stored draft: no build at all.
    expect(calls.build[0]!.rebuild).toBe(true);
    expect(calls.build[0]!.expected_revision).toBe(state.session.revision);
    expect(res).toEqual({ state, handOff: false });
  });

  it("does not rebuild a first draft", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = { ...(await c.state()), plan: null };
    const { io, calls } = fakeIO(state);
    await buildPlanDraft(io);
    expect(calls.build[0]!.rebuild).toBe(false);
  });

  it("keeps the request id for a retry and drops it after an answer", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const retry = fakeIO(state, {
      answer: async () => ({
        data: { status: "retry", message: "Noch einmal versuchen." },
        arnold: {},
      }),
    });
    await expect(buildPlanDraft(retry.io)).rejects.toMatchObject({
      code: "PLAN_BUILD",
      message: "Noch einmal versuchen.",
    });
    await expect(buildPlanDraft(retry.io)).rejects.toBeDefined();
    expect(retry.calls.build.map((a) => a.request_id)).toEqual([
      "req-1",
      "req-1",
    ]);
    // A conflict ends the request: the next one is new.
    const conflict = fakeIO(state, {
      answer: async () => ({
        data: { status: "retry", message: "Stand geändert." },
        arnold: { code: "REVISION_CONFLICT" },
      }),
    });
    await expect(buildPlanDraft(conflict.io)).rejects.toBeDefined();
    expect(conflict.cache.current).toBeNull();
  });

  it("shows what a blocked build says, with the state it names", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const { io, accepted } = fakeIO(state, {
      answer: async () => ({
        data: {
          status: "blocked",
          message: "Mit vier Tagen ohne Ruhetag lässt sich kein Plan bauen.",
        },
        arnold: { onboarding_view: view(state) },
      }),
    });
    const failure = await buildPlanDraft(io).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(ArnoldCallError);
    expect(setupErrorText(failure, "build")).toBe(
      "Mit vier Tagen ohne Ruhetag lässt sich kein Plan bauen.",
    );
    expect(accepted).toEqual([state]);
  });

  it("goes the way through the chat when the server asks for it", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const { io, calls, cache } = fakeIO(state, {
      answer: async () => ({
        data: { status: "needs_chat", message: "Im Chat bauen." },
        arnold: {},
      }),
    });
    expect(await buildPlanDraft(io)).toEqual({ state, handOff: true });
    expect(calls.request).toBe(1);
    expect(cache.current).toBeNull();
  });

  it("goes through the chat without a direct build", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const { io, calls } = fakeIO(state, { direct: false });
    expect(await buildPlanDraft(io)).toEqual({ state, handOff: true });
    expect(calls.build).toHaveLength(0);
  });

  it("loads the saved draft when the host stripped the card's metadata", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const { io, calls } = fakeIO(state, {
      answer: async () => ({
        data: { status: "draft_ready", message: "ok" },
        arnold: {},
      }),
    });
    expect(await buildPlanDraft(io)).toEqual({ state, handOff: false });
    expect(calls.read).toBe(1);
  });
});

describe("H4/K1: the wait for Arnold's own build ends", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("says after the first mark that it takes longer", () => {
    expect(directHintOf(0)).toBeNull();
    expect(directHintOf(1)).toBe("slow");
    expect(directHintOf(2)).toBe("slow");
  });

  it("gives up at the deadline with a timeout the card words", async () => {
    const call = watchedCall("build_onboarding_plan", 90_000);
    const result = call
      .run(() => new Promise<string>(() => {}))
      .catch((e: unknown) => e);
    await vi.advanceTimersByTimeAsync(89_999);
    let settled = false;
    void result.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const e = await result;
    expect(e).toBeInstanceOf(HostCallError);
    expect(e).toMatchObject({ kind: "timeout" });
    expect(setupErrorText(e, "build")).toContain("tippe noch einmal");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("asks again with the same call after 'Noch einmal anfragen'", async () => {
    const call = watchedCall("build_onboarding_plan", 90_000);
    const answers: ((v: string) => void)[] = [];
    const result = call.run(
      () => new Promise<string>((resolve) => answers.push(resolve)),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    call.abandon();
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toHaveLength(2);
    // The first, late answer is dropped; the second counts.
    answers[0]!("old");
    answers[1]!("new");
    await expect(result).resolves.toBe("new");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("passes a failure of the call on unchanged", async () => {
    const call = watchedCall("x", 1000);
    const refused = new ArnoldCallError("x", "PLAN_BUILD", "Nein.");
    await expect(call.run(() => Promise.reject(refused))).rejects.toBe(refused);
  });
});
