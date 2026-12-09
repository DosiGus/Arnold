import type { Locator, Page } from "@playwright/test";

/**
 * On a Mac in use, Playwright's WebKit now and then delivers a click that is
 * meant for an iframe to the page around it, far outside the window (measured
 * 09.12.2026 with a bare page, an iframe and a button, without Arnold: 59 of
 * 480 clicks at x = -1400 to 3000 in a 375 px window, always in series of a
 * few seconds; none without an iframe, none in Chromium). Playwright counts
 * such a click as done, so a test fails at whatever came next.
 *
 * The host page can tell: no click of a user lies outside its window. Only
 * then is the click made again. A click that reached the card and did nothing
 * is never repeated: that would be a fault of the card.
 */
const GIVE_UP_MS = 15_000;
let patched = false;

type Counted = Window & { strayClicks?: number };

const strayClicks = (page: Page) =>
  page.evaluate(() => (window as Counted).strayClicks ?? 0);

export async function keepStrayClicks(page: Page) {
  if (page.context().browser()?.browserType().name() !== "webkit") return;
  await page.addInitScript(() => {
    if (window.parent !== window) return;
    const host = window as Counted;
    document.addEventListener(
      "pointerdown",
      (e) => {
        if (e.clientX < 0 || e.clientX > window.innerWidth)
          host.strayClicks = (host.strayClicks ?? 0) + 1;
      },
      true,
    );
  });
  if (patched) return;
  patched = true;
  const locator = Object.getPrototypeOf(page.locator("body")) as Pick<
    Locator,
    "click" | "check" | "uncheck"
  >;
  for (const name of ["click", "check", "uncheck"] as const) {
    const once = locator[name];
    locator[name] = async function (this: Locator, options?: object) {
      const until = Date.now() + GIVE_UP_MS;
      for (;;) {
        const before = await strayClicks(this.page());
        let failure: unknown;
        try {
          await once.call(this, options);
        } catch (e) {
          failure = e;
        }
        const strayed =
          (await strayClicks(this.page()).catch(() => before)) > before;
        if (strayed && Date.now() < until) {
          await this.page().waitForTimeout(100);
          continue;
        }
        if (failure) throw failure;
        return;
      }
    };
  }
}
