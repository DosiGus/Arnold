/**
 * Stress test, small items: in dark mode the confirmed (disabled) ticks of the
 * health notice were dark on dark. The stylesheet overrides the SDK's colours.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync("src/views/index.css", "utf8").replace(/\s+/g, " ");

describe("a disabled tick in dark mode", () => {
  it("gets a visible box and mark", () => {
    expect(css).toContain(
      '[data-theme="dark"] [role="checkbox"][data-disabled][data-state="checked"] { border-color: var(--gray-600); background-color: var(--gray-600); }',
    );
    expect(css).toContain(
      '[data-theme="dark"] [role="checkbox"][data-disabled] > *::after { background: var(--gray-0); }',
    );
  });
});
