/**
 * Findings of the second click test of the plan proposal (U3 ff.).
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { EMPTY, viewOf } from "../src/views/demo/model";
import { notesError } from "../src/views/model/onboarding";
import { ProfileStep } from "../src/views/onboarding/steps";

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: unknown }) => children,
  useCallTool: () => ({ callToolAsync: () => new Promise(() => {}) }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));

const noop = () => {};

const profileScreen = (notes: string) =>
  renderToStaticMarkup(
    <ProfileStep
      view={viewOf({
        profile: { ...EMPTY, strength: true, notes },
        plan: null,
        confirmed: false,
        wearable: "open",
        done: false,
      })}
      busy={null}
      update={noop}
      onCreate={noop}
    />,
  );

describe("U3: wishes over the limit", () => {
  it("names the count and the limit, spaces around not counted", () => {
    expect(notesError("a".repeat(600))).toBeNull();
    expect(notesError(`  ${"a".repeat(600)}  `)).toBeNull();
    expect(notesError("a".repeat(601))).toContain("601 Zeichen");
    expect(notesError("a".repeat(601))).toContain("600");
  });

  it("says it at the field and at the button", () => {
    const long = profileScreen("Knie ".repeat(130));
    expect(long).toContain("Zeichen, höchstens 600");
    expect(long).toContain("Bitte kürze erst");
    expect(profileScreen("Knie schonen")).not.toContain("Bitte kürze erst");
  });
});
