import AxeBuilder from "@axe-core/playwright";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createHttpApp } from "../../src/server/http";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { WEEKDAYS } from "../../src/shared/weekdays";
import { NOTICE } from "../helpers/health-notice";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * The exercise animations outside the proposal: in the mobility card, in the
 * morning routine to tick off and in the running strength training.
 * 375 px, light and dark; own server on a free port with a new account.
 */
test.use({ viewport: { width: 375, height: 2600 } });
const SHOTS = resolve("test-results/exercise-motion");
mkdirSync(SHOTS, { recursive: true });

/** Opens the first animation there is and closes it again. */
async function play(page: Page, app: FrameLocator, shot: string) {
  const first = app.getByRole("button", { name: /^So geht / }).first();
  const name = (await first.getAttribute("aria-label"))!.slice(8);
  await first.click();
  await expect(first).toHaveAttribute("aria-expanded", "true");
  const video = app.locator("video");
  await expect(video).toHaveCount(1);
  await expect
    .poll(() => video.evaluate((v: HTMLVideoElement) => v.readyState))
    .toBeGreaterThan(1);
  await expect(
    app.getByRole("button", { name: `Animation abspielen: ${name}` }),
  ).toBeVisible();
  await page.waitForTimeout(400);
  await page
    .locator("iframe")
    .screenshot({ path: `${SHOTS}/${shot}.png`, animations: "disabled" });
  const axe = await new AxeBuilder({ page })
    .include(["iframe", "body"])
    .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
    .analyze();
  expect(
    axe.violations.flatMap((v) => v.nodes.map((n) => `${v.id}: ${n.html}`)),
  ).toEqual([]);
  expect(
    await app
      .locator("html")
      .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
  ).toBe(true);
  await first.click();
  await expect(video).toHaveCount(0);
}

for (const theme of ["light", "dark"] as const)
  test(`animations in mobility and strength (${theme})`, async ({ page }) => {
    test.setTimeout(60_000);
    // Nothing moves by itself, so the pictures stay the same.
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    const server = createHttpApp({
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: [],
      workoutRuntime: createFixtureOnboarding({
        dataset: newTrackerDataset("trk_exercise_motion"),
      }),
    }).listen(0, "127.0.0.1");
    try {
      await new Promise((ready) => server.once("listening", ready));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await page.goto(`${base}/health`);
      const write = async (
        name: string,
        args: Record<string, unknown> = {},
      ) => {
        const res = (await callTool(page, name, {
          request_id: crypto.randomUUID(),
          ...args,
        })) as { ok?: boolean; error?: unknown };
        expect(res?.ok, `${name} ${JSON.stringify(res)}`).toBe(true);
      };
      await callTool(page, "show_arnold_onboarding", {});
      await write("update_onboarding_profile", {
        profile: {
          path: "arnold_plan",
          person: { health_notice: NOTICE },
          training: {
            modules: {
              strength: true,
              running: false,
              mobility: true,
              morning_routine: true,
            },
            primary_goal: "muscle_gain",
            mobility: {
              wants: true,
              morning: {
                weekdays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
                minutes: 10,
              },
              sessions: null,
              stiff_areas: ["hips"],
            },
            days_per_week: 3,
            // Today is a strength day.
            training_days: [0, 2, 4].map(
              (d) => WEEKDAYS[(new Date().getDay() + 6 + d) % 7]!,
            ),
            session_minutes: 60,
            places: ["gym"],
            strength_background: { recent: "regular", years: "gt3" },
          },
        },
      });
      const built = (await callTool(page, "build_onboarding_plan", {
        request_id: crypto.randomUUID(),
      })) as { status: string };
      expect(built.status, JSON.stringify(built)).not.toMatch(
        /blocked|retry|needs_chat/,
      );
      const { plan } = (await callTool(page, "get_onboarding_state")) as {
        plan: { plan_version_id: string; row_revision: number };
      };
      await write("confirm_onboarding_plan", {
        confirmation: {
          plan_version_id: plan.plan_version_id,
          row_revision: plan.row_revision,
          confirmed: true,
        },
      });
      await write("finish_arnold_setup");

      const card = async (query: string) => {
        const { app, errors } = await open(
          page,
          base,
          `${query}&theme=${theme}`,
        );
        await app.locator("body").evaluate((body, dark) => {
          body.style.background = dark ? "#212121" : "#ffffff";
        }, theme === "dark");
        return { app, errors };
      };
      const today = await card(
        "?tool=show_arnold_mobility&card=mobility_today",
      );
      await play(page, today.app, `mobility-${theme}`);
      expect(today.errors).toEqual([]);

      // The same routine to tick off, from the dashboard's own card.
      const routine = await card("?card=home");
      await routine.app
        .getByRole("listitem")
        .filter({ hasText: "Morgenroutine" })
        .getByRole("button", { name: /Starten/ })
        .click();
      await play(page, routine.app, `morning-${theme}`);
      expect(routine.errors).toEqual([]);

      const strength = await card("?card=today");
      await play(page, strength.app, `strength-${theme}`);
      expect(strength.errors).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
