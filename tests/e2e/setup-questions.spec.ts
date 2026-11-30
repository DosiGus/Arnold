import AxeBuilder from "@axe-core/playwright";
import { test, expect, type FrameLocator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { open } from "./host";

/**
 * The setup, one question at a time: strength and running by taps alone, on a
 * 375 px phone, light and dark. The two runs need an untouched account each, so
 * the file starts its own card servers (8870/8874; the new accounts are +1 and
 * +3).
 */
test.use({ viewport: { width: 375, height: 812 } });

const SHOTS = resolve("test-results/setup-questions");
mkdirSync(SHOTS, { recursive: true });

let server: ChildProcess;
let first = 0;
test.beforeAll(async ({}, info) => {
  first = info.project.name === "webkit" ? 8874 : 8870;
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

async function audit(page: Page, app: FrameLocator, name: string) {
  // Let transitions end before colours are measured.
  await page.waitForTimeout(600);
  await page
    .locator("iframe")
    .screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
  const axe = await new AxeBuilder({ page })
    .include(["iframe", "body"])
    // The card is part of the host's page: page-level rules do not apply.
    .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
    .analyze();
  expect(
    axe.violations.flatMap((v) =>
      v.nodes
        // The library's green soft badge in light (docs/DESIGN.md).
        .filter(
          (n) =>
            !(
              v.id === "color-contrast" &&
              /data-color="success"[^>]*data-variant="soft"/.test(n.html)
            ),
        )
        .map((n) => `${name} ${v.id}: ${n.html} ${n.failureSummary}`),
    ),
  ).toEqual([]);
  expect(
    await app
      .locator("html")
      .evaluate((e) => e.scrollWidth <= e.clientWidth + 1),
  ).toBe(true);
}

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`strength and running, one question at a time (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme });
    const { app, errors } = await open(
      page,
      `http://127.0.0.1:${first + account}`,
      `?tool=show_arnold_onboarding&theme=${theme}`,
    );
    await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
    // A card is transparent; behind it stands the chat's own background.
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");

    const progress = (text: string) =>
      expect(app.getByText(text, { exact: true })).toBeVisible();
    const question = (name: string) =>
      app.getByRole("heading", { level: 4, name, exact: true });
    /** The new question is the only open one and has the focus. */
    const arrived = async (name: string) => {
      await expect(question(name)).toBeFocused();
      await expect(app.getByRole("heading", { level: 4 })).toHaveCount(1);
    };
    const radio = (name: string) =>
      app.getByRole("radio", { name, exact: true }).click();
    const button = (name: string) =>
      app.getByRole("button", { name, exact: true });
    const create = button("Trainingsplan erstellen");

    await app.getByRole("button", { name: /Plan mit Arnold/ }).click();

    // Running alone first: it asks how often.
    await app.getByRole("checkbox", { name: "Laufen", exact: true }).check();
    await progress("Frage 1 von 5");
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    await button("Fit bleiben").click();
    await expect(app.getByText("Wähle mindestens eins")).toHaveCount(0);
    // A multiple choice waits for "Weiter".
    await progress("Frage 1 von 5");
    await button("Weiter").click();
    await arrived("Läufe in den letzten 3 Monaten");
    await radio("Mehr als 10");
    await arrived("Erfahrung insgesamt");
    await radio("1 bis 3 Jahre");
    await arrived("Wie oft pro Woche möchtest du laufen?");
    await expect(app.getByRole("radio")).toHaveCount(
      // Geschlecht (3) and the six figures.
      9,
    );
    await radio("2");
    await arrived("Aktuelle Leistung");
    await expect(app.getByText("Freiwillig").last()).toBeVisible();
    await button("Überspringen").click();
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);

    // Strength ticked after running: running is incomplete again.
    await app
      .getByRole("checkbox", { name: "Krafttraining", exact: true })
      .check();
    await progress("Frage 1 von 7");
    await expect(app.getByText("unvollständig")).toBeVisible();
    await audit(page, app, `kraft-frage-1-${theme}`);
    await button("Muskeln aufbauen").click();
    await button("Weiter").click();
    await arrived("Trainiert in den letzten 3 Monaten");
    await radio("Unregelmäßig");
    await arrived("Erfahrung insgesamt");
    await progress("Frage 3 von 8");
    await radio("1 bis 3 Jahre");
    await arrived("Letzte längere Pause");
    await audit(page, app, `kraft-drei-zeilen-${theme}`);

    // An answered line opens its question again, with the answer kept.
    await app.getByRole("button", { name: /^Hauptziel/ }).click();
    await arrived("Hauptziel");
    await expect(button("Muskeln aufbauen")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await button("Weiter").click();
    await arrived("Letzte längere Pause");

    await radio("Keine");
    await arrived("Trainingstage pro Woche");
    await radio("3");
    await arrived("Minuten pro Training");
    await radio("60");
    await arrived("Wo trainierst du?");
    await button("Studio").click();
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await audit(page, app, `kraft-leistung-${theme}`);
    await expect(create).toBeDisabled();
    await button("Überspringen").click();

    // Strength folds to its summary; running opens with the new question.
    await arrived("Wie sollen Kraft und Laufen in deine Trainingstage passen?");
    await expect(button("Krafttraining aufklappen")).toBeVisible();
    await expect(
      app.getByText(/^Muskeln aufbauen · .* · 3× pro Woche · 60 Min\./),
    ).toBeVisible();
    await audit(page, app, `laufen-aufteilung-${theme}`);
    await app.getByRole("radio", { name: /^Aufteilen/ }).click();
    // The voluntary figure was passed over before and stays passed over.
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);
    await expect(button("Laufen aufklappen")).toBeVisible();

    await expect(create).toBeEnabled();
    await audit(page, app, `fertig-${theme}`);
    await create.click();
    await expect(
      app.getByRole("heading", { name: "Arnold baut deinen Plan …" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
