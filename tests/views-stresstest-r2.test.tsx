/**
 * Findings of the second click test of the plan proposal (U3 ff.).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EMPTY, viewOf } from "../src/views/demo/model";
import {
  cardViewOf,
  editedSinceProposal,
  stepBackOf,
} from "../src/views/model/onboarding";
import {
  cardioFinisherOf,
  ProposalWeek,
} from "../src/views/onboarding/proposal-week";
import { PlanStep, ProfileStep } from "../src/views/onboarding/steps";
import { WEEKDAYS } from "../src/shared/weekdays";
import { PLAN_RULES } from "../src/analytics/plan-rules/codes";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
  useViewState: (initial: unknown) => [initial, () => {}],
}));

const noop = () => {};

const profileScreen = () =>
  renderToStaticMarkup(
    <ProfileStep
      view={viewOf({
        profile: { ...EMPTY, strength: true },
        plan: null,
        confirmed: false,
        wearable: "open",
        done: false,
      })}
      busy={null}
      update={noop}
      bodyConsent={{ pending: false, error: null, onGrant: noop }}
      onCreate={noop}
    />,
  );

describe("the short setup page (23.12.2026)", () => {
  it("asks the areas first and keeps the voluntary rest folded", () => {
    const page = profileScreen();
    expect(page).toContain("Was möchtest du machen?");
    expect(page).toContain("Genauer machen");
    // Folded: the body data is not on the page until it is opened.
    expect(page).not.toContain("Gewicht");
    // Gone: the total above the areas, the free wishes, the height.
    for (const gone of ["insgesamt trainieren", "Wünsche", "Größe"])
      expect(page).not.toContain(gone);
    for (const area of ["Krafttraining", "Laufen", "Mobility", "Morgenroutine"])
      expect(page).toContain(area);
  });
});

const planScreen = (state: Parameters<typeof cardViewOf>[0]) =>
  renderToStaticMarkup(
    <PlanStep
      view={cardViewOf(state, "open", "2026-12-03")}
      state={state}
      reload={async () => {}}
      busy={null}
      update={noop}
      onConfirm={noop}
      onRebuild={noop}
      onBack={noop}
    />,
  );

describe("U6: a draft built from other answers", () => {
  it("counts own changes only while the answers are the same (M3)", async () => {
    const c = await proposedPlan(STRENGTH);
    expect(editedSinceProposal(await c.state())).toBe(false);
    const [first] = (await c.state()).plan!.sessions;
    await c.edit([
      {
        type: "set_session_weekday",
        session_id: first!.session_id,
        preferred_weekday: 6,
      },
    ]);
    const state = { ...(await c.state()), plan_outdated: true as const };
    // The notice "Deine Angaben haben sich geändert" says it; a second box
    // about lost changes would only repeat it.
    expect(editedSinceProposal(state)).toBe(false);
    expect(editedSinceProposal(await c.state())).toBe(true);
  });

  it("says so above the plan too", async () => {
    const c = await proposedPlan(STRENGTH);
    const notices = (html: string) =>
      html.split("Deine Angaben haben sich geändert").length - 1;
    expect(notices(planScreen(await c.state()))).toBe(0);
    const html = planScreen({
      ...(await c.state()),
      plan_outdated: true as const,
    });
    expect(notices(html)).toBe(2);
    expect(html.indexOf("Deine Angaben haben")).toBeLessThan(
      html.indexOf("Dein Ziel"),
    );
  });
});

describe("the cardio tick while saving", () => {
  it("takes a second tap instead of dropping it", () => {
    const sent: unknown[] = [];
    const finisher = cardioFinisherOf(
      {
        plan: {
          sessions: [{ session_id: "s1", exercises: [{ status: "active" }] }],
        },
        proposal: { cardio_recommended: true },
      } as unknown as Parameters<typeof cardioFinisherOf>[0],
      {
        pending: true,
        error: null,
        clearError: noop,
        edit: async (edits) => (sent.push(edits), true),
      },
    )!;
    expect(finisher.disabled).toBe(false);
    void finisher.onChange(false);
    expect(sent).toHaveLength(1);
  });
});

describe("a plan of runs only", () => {
  const week = (state: object) =>
    renderToStaticMarkup(
      <ProposalWeek
        state={state as never}
        plan={{ days: [] } as never}
        editor={{
          pending: false,
          error: null,
          clearError: noop,
          edit: async () => true,
        }}
      />,
    );
  const run = {
    session_id: "r1",
    status: "active",
    preferred_weekday: 1,
  };
  const strength = {
    session_id: "s1",
    preferred_weekday: 2,
    exercises: [{ status: "active" }],
  };

  it("says nothing about strength sessions", () => {
    const only = week({ plan: { sessions: [], run_sessions: [run] } });
    expect(only).not.toContain("Krafteinheit");
    const both = week({
      plan: { sessions: [strength], run_sessions: [run] },
    });
    expect(both).toContain("Verpasst du eine Krafteinheit");
  });

  it("recommends no area nobody chose", () => {
    const rule = PLAN_RULES.find((r) => r.code === "beginner_days_capped")!;
    expect(rule.text_de).not.toContain("Mobility");
  });
});

describe("Zurück from the wait for the proposal", () => {
  it("leads to the answers", () => {
    expect(stepBackOf(1, true)).toBe(1);
    expect(stepBackOf(1, false)).toBe(0);
    expect(stepBackOf(2, false)).toBe(1);
  });
});

describe("seven strength days", () => {
  const screen = (days: number) =>
    renderToStaticMarkup(
      <ProfileStep
        view={viewOf({
          profile: {
            ...EMPTY,
            strength: true,
            trainingDays: WEEKDAYS.slice(0, days),
          } as never,
          plan: null,
          confirmed: false,
          wearable: "open",
          done: false,
        })}
        busy={null}
        update={noop}
        bodyConsent={{ pending: false, error: null, onGrant: noop }}
        onCreate={noop}
      />,
    );

  it("are refused before sending, with the reason", () => {
    expect(screen(7)).toContain("Mindestens ein Ruhetag");
    expect(screen(6)).not.toContain("Mindestens ein Ruhetag");
  });
});
