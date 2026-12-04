import AxeBuilder from "@axe-core/playwright";
import { test, expect, type FrameLocator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { open } from "./host";

/**
 * The setup, one question at a time: strength and running by taps alone, with
 * the voluntary exercise preferences, on a 375 px phone, light and dark. The two runs need an untouched account each, so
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
    test.setTimeout(120_000);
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
    const day = (name: string) => button(name);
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
    await arrived("An welchen Tagen möchtest du laufen?");
    // Weekdays, not numbers: Do and So stand preselected; only Geschlecht (3)
    // keeps radios.
    await expect(app.getByRole("radio")).toHaveCount(3);
    await expect(day("Do")).toHaveAttribute("aria-pressed", "true");
    await expect(day("So")).toHaveAttribute("aria-pressed", "true");
    await expect(day("Mo")).toHaveAttribute("aria-pressed", "false");
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await expect(app.getByText("Freiwillig").last()).toBeVisible();
    await button("Überspringen").click();
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);

    // Strength ticked after running: the runs keep their weekdays, the
    // placement is derived from them, so running stays complete.
    await app
      .getByRole("checkbox", { name: "Krafttraining", exact: true })
      .check();
    await progress("Frage 1 von 8");
    await expect(app.getByText("unvollständig")).toHaveCount(0);
    await audit(page, app, `kraft-frage-1-${theme}`);
    await button("Muskeln aufbauen").click();
    await button("Weiter").click();
    await arrived("Trainiert in den letzten 3 Monaten");
    await radio("Unregelmäßig");
    await arrived("Erfahrung insgesamt");
    await progress("Frage 3 von 9");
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
    // Mo, Mi, Fr stand preselected; the picked days are confirmed with "Weiter".
    for (const d of ["Mo", "Mi", "Fr"])
      await expect(day(d)).toHaveAttribute("aria-pressed", "true");
    await button("Weiter").click();
    await arrived("Minuten pro Training");
    await radio("60");
    await arrived("Wo trainierst du?");
    await button("Studio").click();
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await audit(page, app, `kraft-leistung-${theme}`);
    // Running was answered already; only the voluntary figure is open.
    await expect(create).toBeEnabled();
    await button("Überspringen").click();

    // The voluntary exercise preferences come last; "Überspringen" leaves them.
    const preferences = "Gibt es Übungen, die du magst oder meidest?";
    await arrived(preferences);
    await expect(app.getByText("Arnold plant danach.")).toBeVisible();
    await audit(page, app, `uebungen-frage-${theme}`);
    await button("Überspringen").click();

    // Strength folds; running was answered with weekdays before and is
    // incomplete only because the placement now depends on the strength days.
    await expect(button("Krafttraining aufklappen")).toBeVisible();
    await expect(button("Laufen aufklappen")).toBeVisible();
    await button("Laufen aufklappen").click();
    await app.getByRole("button", { name: /^Lauftage/ }).click();
    await arrived("An welchen Tagen möchtest du laufen?");
    // Strength days carry the hint "Kraft"; hard runs never share leg days.
    await expect(
      app.getByText(
        "Harte Läufe und Beintraining werden nie am selben Tag geplant.",
      ),
    ).toBeVisible();
    await expect(app.getByText("Kraft", { exact: true })).toHaveCount(3);
    await audit(page, app, `laufen-aufteilung-${theme}`);
    await button("Weiter").click();
    // The voluntary figure was passed over before and stays passed over.
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);
    await expect(button("Laufen aufklappen")).toBeVisible();

    await expect(create).toBeEnabled();
    await audit(page, app, `fertig-${theme}`);

    // The skipped preferences are changed later: two liked, one avoided.
    await button("Krafttraining aufklappen").click();
    await app.getByRole("button", { name: /^Übungen Übersprungen/ }).click();
    await arrived(preferences);
    await button("Übungen auswählen").click();
    const toggle = (list: string, exercise: string) =>
      button(`${list}: ${exercise}`);
    const pressed = (list: string, exercise: string, on: boolean) =>
      expect(toggle(list, exercise)).toHaveAttribute("aria-pressed", `${on}`);
    // All groups start folded; one is open at a time.
    const group = (name: string) =>
      app.getByRole("button", { name: new RegExp(`^${name}`) });
    const folded = (name: string, closed: boolean) =>
      expect(group(name)).toHaveAttribute("aria-expanded", `${!closed}`);
    for (const name of ["Brust", "Rücken", "Beine", "Bauch"])
      await folded(name, true);
    await expect(app.getByRole("button", { name: /^Mag ich:/ })).toHaveCount(0);
    await audit(page, app, `uebungen-eingeklappt-${theme}`);

    // Basic lifts first; the rest of a group on demand.
    await group("Rücken").click();
    await group("Brust").click();
    await folded("Rücken", true);
    await folded("Brust", false);
    await expect(toggle("Mag ich", "Latzug")).toHaveCount(0);
    const rows = app.getByRole("region", { name: "Brust" }).locator("li");
    await expect(toggle("Mag ich", "Bankdrücken")).toBeVisible();
    const basic = await rows.count();
    await button("Mehr anzeigen: Brust").click();
    expect(await rows.count()).toBeGreaterThan(basic);
    await button("Weniger anzeigen: Brust").click();
    await expect(rows).toHaveCount(basic);

    // A search lists its hits without groups.
    const search = app.getByRole("searchbox", { name: "Übung suchen" });
    await search.fill("xyz");
    await expect(app.getByText("Keine Übung gefunden.")).toBeVisible();
    await search.fill("kreuzheben");
    await expect(group("Rücken")).toHaveCount(0);
    await expect(toggle("Mag ich", "Bankdrücken")).toHaveCount(0);
    await expect(toggle("Mag ich", "Kreuzheben")).toBeVisible();
    await expect(toggle("Mag ich", "Rumänisches Kreuzheben")).toBeVisible();
    await search.fill("");

    await toggle("Mag ich", "Bankdrücken").click();
    // A second tap takes it back, the other choice replaces it.
    await toggle("Mag ich", "Bankdrücken").click();
    await pressed("Mag ich", "Bankdrücken", false);
    await toggle("Meide ich", "Bankdrücken").click();
    await pressed("Meide ich", "Bankdrücken", true);
    await toggle("Mag ich", "Bankdrücken").click();
    await pressed("Mag ich", "Bankdrücken", true);
    await pressed("Meide ich", "Bankdrücken", false);
    await group("Beine").click();
    await toggle("Mag ich", "Kniebeugen").click();
    await pressed("Mag ich", "Kniebeugen", true);
    const box = async () => {
      for (const list of ["Mag ich", "Meide ich"]) {
        const size = (await toggle(list, "Kniebeugen").boundingBox())!;
        expect(size.height).toBeGreaterThanOrEqual(44);
        expect(size.width).toBeGreaterThanOrEqual(44);
      }
    };
    await box();
    await group("Rücken").click();
    await toggle("Meide ich", "Kreuzheben").click();
    await pressed("Meide ich", "Kreuzheben", true);
    await expect(
      app.getByText(
        "Mag ich: Bankdrücken, Kniebeugen · Meide ich: Kreuzheben",
        { exact: true },
      ),
    ).toBeVisible();
    await expect(group("Brust")).toHaveAccessibleName(/1 mag ich$/);
    await expect(group("Rücken")).toHaveAccessibleName(/1 meide ich$/);
    // The list grows with the card instead of scrolling on its own.
    expect(
      await app
        .locator("section[aria-label]")
        .evaluateAll((all) =>
          all.every((e) => e.scrollHeight <= e.clientHeight + 1),
        ),
    ).toBe(true);
    await audit(page, app, `uebungen-auswahl-${theme}`);
    await button("Weiter").last().click();
    await button("Krafttraining aufklappen").click();
    const line = app.getByRole("button", {
      name: /^Übungen 2 mag ich, 1 meide ich/,
    });
    await expect(line).toBeVisible();

    // A reload keeps both lists.
    await page.waitForTimeout(800);
    await page.reload();
    await expect(page.locator("#host-status")).toHaveAttribute(
      "data-initialized",
      "true",
    );
    await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");
    await button("Krafttraining aufklappen").click();
    // "Aktuelle Leistung" was only passed over, so it is open again.
    await expect(question("Aktuelle Leistung")).toBeVisible();
    await button("Überspringen").click();
    await button("Krafttraining aufklappen").click();
    await line.click();
    await folded("Brust", true);
    await group("Brust").click();
    await pressed("Mag ich", "Bankdrücken", true);
    await group("Beine").click();
    await pressed("Mag ich", "Kniebeugen", true);
    await group("Rücken").click();
    await pressed("Meide ich", "Kreuzheben", true);
    await create.click();
    await expect(
      app.getByRole("heading", { name: "Deine Angaben werden ausgewertet …" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
