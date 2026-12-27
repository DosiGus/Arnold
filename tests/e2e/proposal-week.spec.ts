import { NOTICE } from "../helpers/health-notice";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { planFixtureDataset } from "../../src/server/plan/fixture";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * The week of the plan proposal: fixed days, one session moved,
 * the cardio box, then confirming. 375 px, light and dark. Each run needs an
 * untouched account, so the file starts its own card servers (8880/8884; the
 * new accounts are +1 and +3).
 */
test.use({ viewport: { width: 375, height: 812 } });

const SHOTS = resolve("test-results/proposal-week");
mkdirSync(SHOTS, { recursive: true });

let server: ChildProcess;
let first = 0;
test.beforeAll(async ({}, info) => {
  first = info.project.name === "webkit" ? 8884 : 8880;
  server = spawn(
    process.execPath,
    ["--import", "tsx", "tests/fixtures/skybridge-server.ts"],
    { env: { ...process.env, SKYBRIDGE_PORT: String(first) }, stdio: "ignore" },
  );
  await expect
    .poll(
      async () =>
        Promise.all(
          [1, 3].map((n) =>
            fetch(`http://127.0.0.1:${first + n}/health`).then(
              (r) => r.ok,
              () => false,
            ),
          ),
        ),
      { timeout: 20_000 },
    )
    .toEqual([true, true]);
});
test.afterAll(() => {
  server?.kill();
});

async function audit(page: Page, name: string, theme: string) {
  const app = page.frameLocator("iframe");
  // Let transitions end before colours are measured.
  await page.waitForTimeout(600);
  await page.locator("iframe").screenshot({
    path: `${SHOTS}/OBP-010-${name}-${theme}.png`,
    animations: "disabled",
  });
  const axe = await new AxeBuilder({ page })
    .include(["iframe", "section[aria-labelledby=proposal-week]"])
    .analyze();
  expect(
    axe.violations.flatMap((v) =>
      v.nodes.map((n) => `${name} ${v.id}: ${n.html} ${n.failureSummary}`),
    ),
  ).toEqual([]);
  expect(
    await app
      .locator("html")
      .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
  ).toBe(true);
}

/** A new account with a proposal for losing weight: three strength days. */
async function propose(page: Page, base: string) {
  await open(page, base);
  const write = async (name: string, args: Record<string, unknown>) => {
    const res = (await callTool(page, name, {
      request_id: crypto.randomUUID(),
      ...args,
    })) as { error?: { message: string } } | undefined;
    expect(res?.error?.message, name).toBeUndefined();
  };
  await callTool(page, "show_arnold_onboarding", {});
  await write("update_onboarding_profile", {
    profile: {
      path: "own_plan",
      person: { health_notice: NOTICE },
      training: {
        modules: { running: false, mobility: false, morning_routine: false },
        primary_goal: "fat_loss",
        days_per_week: 3,
        session_minutes: 60,
        places: ["gym"],
        strength_background: { recent: "regular", years: "1to3" },
      },
    },
  });
  await write("request_onboarding_plan", {});
  const brief = (await callTool(page, "get_onboarding_brief", {})) as {
    exercise_catalog: { exercise_id: string }[];
  };
  await write("submit_onboarding_plan_proposal", {
    name: "Ganzkörper",
    origin: "ai_proposal",
    sessions: ["Beinfokus", "Rückenfokus", "Brustfokus"].map(
      (session_name, i) => ({
        session_name,
        preferred_weekday: [1, 3, 5][i],
        cardio_finisher_min: 10,
        exercises: [
          {
            exercise_id: brief.exercise_catalog[i]!.exercise_id,
            target_sets: 3,
            rep_min: 8,
            rep_max: 12,
          },
        ],
      }),
    ),
  });
}

type Stored = {
  plan: {
    sessions: {
      session_name: string;
      preferred_weekday?: number | null;
      cardio_finisher_min?: number | null;
    }[];
  };
};

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`fixed days and the cardio box (${theme})`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: theme });
    const base = `http://127.0.0.1:${first + account}`;
    await propose(page, base);
    const { app, errors } = await open(
      page,
      base,
      `?tool=show_arnold_onboarding&theme=${theme}`,
    );
    await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");

    const stored = async () =>
      (
        (await callTool(page, "get_onboarding_state", {})) as Stored
      ).plan.sessions.map((s) => s.preferred_weekday ?? null);
    const cardioStored = async () =>
      (
        (await callTool(page, "get_onboarding_state", {})) as Stored
      ).plan.sessions.map((s) => s.cardio_finisher_min ?? null);

    const week = app.getByRole("region", { name: "Deine Woche" });
    const days = week.getByRole("list", { name: "Wochentage" });
    const dayOf = (name: string) =>
      app.getByRole("group", { name: `Tag für ${name}` }).getByRole("button");

    // The day picker sits in the timeline card and shows once it is open.
    const openCard = async (name: string) => {
      const card = app
        .getByRole("button", { name: new RegExp(name), expanded: false })
        .first();
      // A card that is already open has no closed button: nothing to do.
      if (await card.isVisible()) await card.click();
    };
    // An open card takes the full width of the timeline and names its day;
    // the closed cards keep weekday and rail beside them.
    const list = app.getByRole("list", { name: "Wochenplan" });
    const monday = list.getByRole("listitem").first();
    const cardOf = (name: string) =>
      list.getByRole("button", { name: new RegExp(name) }).first();
    const inset = async (name: string) =>
      (await cardOf(name).boundingBox())!.x - (await list.boundingBox())!.x;
    await expect(monday.getByText("Mo", { exact: true })).toBeVisible();
    expect(await inset("Beinfokus")).toBeGreaterThan(60);
    await openCard("Beinfokus");
    await expect(cardOf("Beinfokus")).toContainText("Montag");
    await expect(monday.getByText("Mo", { exact: true })).toHaveCount(0);
    expect(await inset("Beinfokus")).toBeLessThan(3);
    expect(await inset("Rückenfokus")).toBeGreaterThan(60);
    await expect(dayOf("Beinfokus")).toContainText("Montag");
    await expect(days.getByRole("listitem").nth(0)).toContainText("Kraft");
    for (const target of [dayOf("Beinfokus")])
      expect(
        (await target.boundingBox())!.height,
        String(target),
      ).toBeGreaterThanOrEqual(44);
    await week.scrollIntoViewIfNeeded();
    await audit(page, "feste-tage", theme);

    await expect(week).toContainText(
      "Verpasst du eine Krafteinheit, ist sie beim nächsten Mal dran.",
    );
    await expect(dayOf("Beinfokus")).toBeVisible();
    await expect.poll(stored).not.toContain(null);
    const before = await stored();

    // A day that is taken: the two sessions swap.
    const names = [
      "Montag",
      "Dienstag",
      "Mittwoch",
      "Donnerstag",
      "Freitag",
      "Samstag",
      "Sonntag",
    ];
    await dayOf("Beinfokus").click();
    await app.getByRole("option", { name: names[before[1]! - 1]! }).click();
    await app.getByRole("button", { name: "Tage tauschen" }).click();
    await expect.poll(stored).toEqual([before[1], before[0], before[2]]);
    await openCard("Rückenfokus");
    await expect(dayOf("Rückenfokus")).toContainText(names[before[0]! - 1]!);

    // The cardio box, off and on again.
    await openCard("Beinfokus");
    const cardio = app
      .getByRole("checkbox", { name: /lockeres Cardio danach/ })
      .first();
    await expect(cardio).toBeChecked();
    await cardio.scrollIntoViewIfNeeded();
    await audit(page, "cardio", theme);
    await cardio.click();
    await expect(cardio).not.toBeChecked();
    await expect.poll(cardioStored).toEqual([null, null, null]);
    await cardio.click();
    await expect(cardio).toBeChecked();
    await expect.poll(cardioStored).toEqual([15, 15, 15]);

    // The newest revision is confirmed.
    await app.getByRole("button", { name: "Plan bestätigen" }).click();
    await expect(
      app.getByRole("heading", { name: "Mit der Garmin-Uhr trainieren" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

/**
 * W7-02: the plan card of the new planning way: hold time in seconds,
 * superset brackets, own cardio as a fourth kind with minutes, intensity and
 * mode, and the stored exception ("Auf deinen Wunsch" with its drawback).
 * A server of its own with the `hold_cardio` plan (invented data).
 */
for (const theme of ["light", "dark"] as const) {
  test(`plan card: hold, superset, cardio, exception at 375 px (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    const server = createHttpApp({
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: [],
      workoutRuntime: createFixtureOnboarding({
        dataset: planFixtureDataset("hold_cardio"),
      }),
    }).listen(0, "127.0.0.1");
    try {
      await new Promise((ready) => server.once("listening", ready));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const { app, errors } = await open(page, base, `?theme=${theme}`);
      await app.getByRole("button", { name: "Trainingsplan" }).click();
      await expect(
        app.getByRole("heading", { name: "Dein Plan" }),
      ).toBeVisible();
      // Own cardio: card with minutes, intensity and mode.
      await expect(
        app.getByRole("heading", { name: "Cardio", exact: true }),
      ).toBeVisible();
      // In the week list and in the cardio box.
      await expect(
        app
          .getByRole("list", { name: "Wochenplan" })
          .getByText("Rad · locker · 30 Min."),
      ).toBeVisible();
      // The stored exception, in the user's words, with its drawback.
      await expect(
        app.getByText(
          "Auf deinen Wunsch: Ich radle am Samstag bewusst nach dem Beintag.",
        ),
      ).toBeVisible();
      await expect(app.getByText(/^Nachteil: Die Beine/)).toBeVisible();
      // Open the session: hold time and superset brackets.
      await app.getByRole("button", { name: /Rumpf/ }).click();
      await expect(app.getByText("3 × 45 s")).toBeVisible();
      await expect(app.getByText("Supersatz A1")).toBeVisible();
      await expect(app.getByText("Supersatz A2")).toBeVisible();
      await page.waitForTimeout(600);
      const axe = await new AxeBuilder({ page })
        .include(["iframe", "section[aria-labelledby=plan-cardio]"])
        .include(["iframe", "section[aria-labelledby=plan-wishes]"])
        .analyze();
      expect(
        axe.violations.flatMap((v) =>
          v.nodes.map((n) => `${v.id}: ${n.html} ${n.failureSummary}`),
        ),
      ).toEqual([]);
      expect(
        await app
          .locator("html")
          .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
      ).toBe(true);
      await page.locator("iframe").screenshot({
        path: `${SHOTS}/W7-02-plan-card-${theme}.png`,
        animations: "disabled",
      });
      expect(errors).toEqual([]);
    } finally {
      server.close();
    }
  });
}
