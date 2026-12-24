/**
 * What a card of the user's says when Arnold says no: at the button that was
 * tapped, and never an instruction meant for the chat. Synthetic data only.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { cardRefusal } from "../src/shared/card-words";
import { MOBILITY_CATALOG } from "../src/shared/mobility-catalog";
import { ArnoldCallError } from "../src/views/arnold-client";
import { LiveMobilityScreen } from "../src/views/live/mobility";
import { cardPlanFrom } from "../src/views/model/onboarding";
import { Flow } from "../src/views/onboarding/flow";
import { renderCard } from "./helpers/card-renderer";
import { proposedPlan, STRENGTH } from "./helpers/v2-proposal";

const host = vi.hoisted(() => ({
  call: (async () => ({})) as (name: string) => Promise<unknown>,
}));
vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: ReactNode }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));
// The answers are given by the test, already read.
vi.mock("../src/views/arnold-client", async (original) => {
  const tools = new Map<string, object>();
  return {
    ...(await original<object>()),
    useArnoldTool: (name: string) => {
      const known = tools.get(name) ?? {
        call: () => host.call(name),
        callWithMeta: () => host.call(name),
        pending: false,
      };
      tools.set(name, known);
      return known;
    },
  };
});
vi.mock("@openai/apps-sdk-ui/components/Button", () => ({
  Button: (p: Record<string, any>) =>
    createElement(
      "button",
      { onClick: p.onClick, disabled: p.disabled || p.loading },
      p.children,
    ),
}));
vi.mock("@openai/apps-sdk-ui/components/Alert", () => ({
  Alert: (p: Record<string, ReactNode>) =>
    createElement("alert", null, p.title, p.description, p.actions),
}));
vi.mock("@openai/apps-sdk-ui/components/Checkbox", () => ({
  Checkbox: () => null,
}));
vi.mock("@openai/apps-sdk-ui/components/Badge", () => ({
  Badge: (p: { children: ReactNode }) => p.children,
}));
vi.mock("@openai/apps-sdk-ui/components/Transition", () => ({
  Animate: (p: { children: ReactNode }) => p.children,
  AnimateLayout: (p: { children: ReactNode }) => p.children,
}));

let card: Awaited<ReturnType<typeof renderCard>> | null = null;
beforeEach(() => void vi.spyOn(console, "error").mockReturnValue());
afterEach(async () => {
  await card?.unmount();
  card = null;
  vi.restoreAllMocks();
});

describe("a routine that is stored already", () => {
  it("is shown as done, without the words for the chat", async () => {
    const overview = {
      profile: { state: "yes", preference: null },
      today: {
        date_local: "2026-12-23",
        items: [
          {
            session_id: "s-m",
            session_name: "Morgenroutine",
            kind: "morning",
            minutes: 5,
            done: false,
            template: {
              items: MOBILITY_CATALOG.slice(0, 2).map((e) => ({
                exercise_id: e.id,
                seconds: 30,
              })),
            },
          },
        ],
      },
      recent: [],
    };
    host.call = async (name) => {
      if (name === "get_mobility_overview") return overview;
      throw new ArnoldCallError(
        name,
        "DUPLICATE_MOBILITY",
        "Die Routine ist schon gespeichert. Den Nutzer fragen, ob er sie noch einmal eintragen will (confirm_duplicate).",
      );
    };
    card = await renderCard(
      <LiveMobilityScreen kind="morning" onBack={() => {}} />,
    );
    const { root } = card;
    await card.tap(/abhaken|erledigt/i);
    await card.tap(/^(Fertig|Routine speichern|Speichern)/);
    await card.until(
      () => root.text.includes("Schon gespeichert."),
      "it says that it is stored",
    );
    expect(root.text).toContain("Routine gespeichert.");
    expect(root.text).not.toMatch(/Nutzer|confirm_duplicate/);
  });
});

describe("a refusal in a card's words", () => {
  it("leaves out what only the chat can act on", () => {
    expect(
      cardRefusal(
        "Der Tag ist belegt. Den Nutzer fragen, welcher Tag passt. Danach update_plan_draft aufrufen.",
      ),
    ).toBe("Der Tag ist belegt.");
    expect(cardRefusal("Mit get_plan neu lesen.")).toBe(
      "Das hat gerade nicht geklappt.",
    );
  });
});

describe("the confirmation of the plan in the setup", () => {
  it("says a refusal once, at the button", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    host.call = async (name) => {
      if (name === "confirm_onboarding_plan")
        throw new ArnoldCallError(name, "TOOL_ERROR", "Gerade geht das nicht.");
      return state;
    };
    card = await renderCard(<Flow initial={state} />);
    const { root } = card;
    await card.tap("Plan bestätigen");
    await card.until(
      () => root.text.includes("Gerade geht das nicht."),
      "the refusal",
    );
    const text = root.text;
    expect(text.split("Gerade geht das nicht.")).toHaveLength(2);
    // Below the plan, right above the button, not at the top of the card.
    const at = text.indexOf("Gerade geht das nicht.");
    expect(text.indexOf("Plan bestätigen") - at).toBeLessThan(60);
    expect(text.indexOf("Plan bestätigen")).toBeGreaterThan(at);
  });
});

describe("an exercise without a weight", () => {
  it("is body weight, not an open weight", async () => {
    const c = await proposedPlan(STRENGTH);
    const state = await c.state();
    const plan = state.plan!;
    const [session] = plan.sessions;
    const [first, second] = session!.exercises;
    const edited = {
      ...plan,
      sessions: [
        {
          ...session!,
          exercises: [
            {
              ...first!,
              target_load_kg: null,
              target_load_basis: "bodyweight_only",
            },
            { ...second!, target_load_kg: null, target_load_basis: "total" },
          ],
        },
      ],
    } as never;
    const shown = cardPlanFrom(
      edited,
      state.plan_insights,
      state.load_estimates,
    )!;
    const [body, open] = shown.days[0]!.exercises;
    expect(body!.noWeight).toBe("Körpergewicht");
    expect(open!.noWeight).toBeUndefined();
  });
});
