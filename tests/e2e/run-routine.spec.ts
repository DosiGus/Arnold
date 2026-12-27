import AxeBuilder from "@axe-core/playwright";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { resolve } from "node:path";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createHttpApp } from "../../src/server/http";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { NOTICE } from "../helpers/health-notice";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * Warm-up, running drills and voluntary mobility of a run: on the proposal,
 * in the plan and on the run card. 375 px, light and dark; own server on a
 * free port with a new account.
 */
test.use({ viewport: { width: 375, height: 812 } });
const SHOTS = resolve("test-results/run-routine");
mkdirSync(SHOTS, { recursive: true });

async function look(
  page: Page,
  app: FrameLocator,
  name: string,
  theme: string,
) {
  // Let transitions end before colours are measured.
  await page.waitForTimeout(600);
  await page.locator("iframe").screenshot({
    path: `${SHOTS}/${name}-${theme}.png`,
    animations: "disabled",
  });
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
}

for (const theme of ["light", "dark"] as const)
  test(`a run opens its warm-up, drills and mobility (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme });
    const server = createHttpApp({
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: [],
      workoutRuntime: createFixtureOnboarding({
        dataset: newTrackerDataset("trk_run_routine"),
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
        })) as {
          ok?: boolean;
          error?: unknown;
          state?: { plan?: { plan_version_id: string; row_revision: number } };
        };
        expect(res?.ok, `${name} ${JSON.stringify(res?.error)}`).toBe(true);
        return res;
      };
      await callTool(page, "show_arnold_onboarding", {});
      await write("update_onboarding_profile", {
        profile: {
          path: "arnold_plan",
          person: { health_notice: NOTICE },
          training: {
            modules: {
              strength: true,
              running: true,
              mobility: false,
              morning_routine: false,
            },
            primary_goal: "endurance_running",
            days_per_week: 5,
            strength_days_per_week: 2,
            session_minutes: 60,
            places: ["gym"],
            strength_background: { recent: "regular", years: "gt3" },
            run: {
              goal: "10k",
              runs_per_week: 3,
              base_minutes_per_week: 150,
              longest_run_4w_min: 60,
              preferred_environment: "outdoor",
              background: { recent: "gt10", years: "gt3" },
              aims: ["faster"],
            },
          },
        },
      });
      const built = (await callTool(page, "build_onboarding_plan", {
        request_id: crypto.randomUUID(),
      })) as { status: string };
      expect(built.status, JSON.stringify(built)).not.toMatch(
        /blocked|retry|needs_chat/,
      );

      const setup = await open(
        page,
        base,
        `?tool=show_arnold_onboarding&theme=${theme}`,
      );
      const app = setup.app;
      await app.locator("body").evaluate((body, dark) => {
        body.style.background = dark ? "#212121" : "#ffffff";
      }, theme === "dark");
      const run = app
        .getByRole("button", { expanded: false })
        .filter({ hasText: /Tempo|Intervall|Schwelle|schnell/i })
        .first();
      await run.click();
      // What the minutes are made of, straight under the duration.
      await expect(app.getByText("Ablauf", { exact: true })).toBeVisible();
      await expect(app.getByText(/^\d+ Min\. locker einlaufen$/)).toBeVisible();
      const before = app.getByRole("button", { name: /Vorher.*Lauf-ABC/ });
      await expect(before).toHaveAttribute("aria-expanded", "false");
      await before.scrollIntoViewIfNeeded();
      await look(page, app, "proposal-closed", theme);
      await before.click();
      await expect(app.getByText("Lauf-ABC, nach dem Einlaufen")).toBeVisible();
      await expect(app.getByText("Fußgelenksarbeit")).toBeVisible();
      await look(page, app, "proposal-before", theme);
      await app.getByRole("button", { name: /Danach, freiwillig/ }).click();
      // One is open at a time.
      await expect(app.getByText("Fußgelenksarbeit")).toHaveCount(0);
      await look(page, app, "proposal-after", theme);
      expect(setup.errors).toEqual([]);

      const state = (await callTool(page, "get_onboarding_state")) as {
        plan: { plan_version_id: string; row_revision: number };
      };
      await write("confirm_onboarding_plan", {
        confirmation: {
          plan_version_id: state.plan.plan_version_id,
          row_revision: state.plan.row_revision,
          confirmed: true,
        },
      });
      await write("finish_arnold_setup");
      await write("plan_run", {
        timezone: "Europe/Berlin",
        workout_date_local: new Date().toLocaleDateString("sv", {
          timeZone: "Europe/Berlin",
        }),
        run_type: "intervals",
        minutes: 45,
      });
      const card = await open(
        page,
        base,
        `?tool=show_arnold_run&card=run_today&theme=${theme}`,
      );
      await card.app.locator("body").evaluate((body, dark) => {
        body.style.background = dark ? "#212121" : "#ffffff";
      }, theme === "dark");
      const warm = card.app.getByRole("button", { name: /Vorher.*Lauf-ABC/ });
      await expect(warm).toBeVisible();
      await look(page, card.app, "run-card", theme);
      await warm.click();
      await expect(card.app.getByText("Kniehebelauf")).toBeVisible();
      await look(page, card.app, "run-card-before", theme);
      expect(card.errors).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  });
