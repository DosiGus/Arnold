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
let serverV2: ChildProcess;
let first = 0;
let firstV2 = 0;
test.beforeAll(async ({}, info) => {
  first = info.project.name === "webkit" ? 8874 : 8870;
  // The new planning way has its own pair (8940/8944), same layout.
  firstV2 = info.project.name === "webkit" ? 8944 : 8940;
  const start = (port: number, planner: "v1" | "v2") =>
    spawn(
      process.execPath,
      ["--import", "tsx", "tests/fixtures/skybridge-server.ts"],
      {
        env: {
          ...process.env,
          SKYBRIDGE_PORT: String(port),
          SKYBRIDGE_PLANNER: planner,
        },
        stdio: "ignore",
      },
    );
  server = start(first, "v1");
  serverV2 = start(firstV2, "v2");
  await expect
    .poll(
      async () =>
        Promise.all(
          [first, firstV2].flatMap((base) =>
            [1, 3].map((n) =>
              fetch(`http://127.0.0.1:${base + n}/health`).then(
                (r) => r.ok,
                () => false,
              ),
            ),
          ),
        ),
      { timeout: 30_000 },
    )
    .toEqual([true, true, true, true]);
});
test.afterAll(() => {
  server?.kill();
  serverV2?.kill();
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
    browserName,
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
      // The page does not jump away: the question stays in the window
      // (the card's frame grows, the host's page scrolls). WebKit never lets
      // a sandboxed frame scroll its host, by scrollIntoView or by focus
      // (checked 09.12.2026 with a bare srcdoc frame), so there the host's
      // own scrolling decides and the card has nothing to check.
      if (browserName === "webkit") return;
      await expect
        .poll(async () => {
          const box = await question(name).boundingBox();
          return (
            box !== null &&
            box.y >= 0 &&
            box.y + box.height <= page.viewportSize()!.height
          );
        })
        .toBe(true);
    };
    const radio = (name: string) =>
      app.getByRole("radio", { name, exact: true }).click();
    const button = (name: string) =>
      app.getByRole("button", { name, exact: true });
    const day = (name: string) => button(name);
    const create = button("Trainingsplan erstellen");

    await app.getByRole("button", { name: /Plan mit Arnold/ }).click();
    // The old planning way asks nothing new: no health notice here.
    await expect(app.getByText("Bevor wir anfangen")).toHaveCount(0);

    // The days in total come first, right below "Über dich", for both areas.
    const total = app.getByRole("radiogroup", {
      name: "Tage pro Woche insgesamt",
    });
    await expect(
      app.getByRole("heading", {
        level: 3,
        name: "An wie vielen Tagen pro Woche willst du insgesamt trainieren?",
      }),
    ).toBeVisible();
    await expect(app.getByText("Kraft und Ausdauer zusammen.")).toBeVisible();
    await total.getByRole("radio", { name: "5", exact: true }).click();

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
    // Weekdays, not numbers, and none preselected: the user names them.
    await expect(
      app.getByRole("radiogroup", { name: "Läufe pro Woche" }),
    ).toHaveCount(0);
    for (const d of ["Mo", "Do", "So"])
      await expect(day(d)).toHaveAttribute("aria-pressed", "false");
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    await day("Do").click();
    await day("So").click();
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await expect(app.getByText("Freiwillig").last()).toBeVisible();
    await button("Überspringen").click();
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);

    // Strength ticked after running: the runs keep their weekdays, so running
    // stays complete (the card sends no placement any more).
    await app
      .getByRole("checkbox", { name: "Krafttraining", exact: true })
      .check();
    // The badge counts every area (running's five questions are done) and the
    // days in total, the question counts its own area: the first of strength's
    // eight.
    await progress("6 von 14");
    await progress("Frage 1 von 8");
    await expect(app.getByText("unvollständig")).toHaveCount(0);
    await audit(page, app, `kraft-frage-1-${theme}`);
    await button("Muskeln aufbauen").click();
    await button("Weiter").click();
    await arrived("Trainiert in den letzten 3 Monaten");
    await radio("Unregelmäßig");
    await arrived("Erfahrung insgesamt");
    // The pause question appeared: the area has nine, this is the third; the
    // badge above says 8 of 15.
    await progress("Frage 3 von 9");
    await progress("8 von 15");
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
    await arrived("An welchen Tagen?");
    // The old route has no "Meine Tage wechseln"; nothing stands preselected.
    await expect(button("Meine Tage wechseln")).toHaveCount(0);
    await expect(day("Mo")).toHaveAttribute("aria-pressed", "false");
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    for (const d of ["Mo", "Mi", "Fr"]) await day(d).click();
    await button("Weiter").click();
    await arrived("Minuten pro Training");
    // Unchanged on the old route: 45 and 75 belong to the new one.
    await expect(
      app
        .getByRole("radiogroup", { name: "Minuten pro Training" })
        .getByRole("radio"),
    ).toHaveText(["30", "60", "90", "120"]);
    await radio("60");
    await arrived("Wo trainierst du?");
    // Several places are possible, and the question says so.
    await expect(app.getByText("Mehrere möglich")).toBeVisible();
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
    // still complete.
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

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`planner v2 asks the new questions (${theme})`, async ({ page }) => {
    test.setTimeout(150_000);
    await page.emulateMedia({ colorScheme: theme });
    const { app, errors } = await open(
      page,
      `http://127.0.0.1:${firstV2 + account}`,
      `?tool=show_arnold_onboarding&theme=${theme}`,
    );
    await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");

    const question = (name: string) =>
      app.getByRole("heading", { level: 4, name, exact: true });
    const arrived = async (name: string) => {
      await expect(question(name)).toBeFocused();
      await expect(app.getByRole("heading", { level: 4 })).toHaveCount(1);
    };
    const radio = (name: string) =>
      app.getByRole("radio", { name, exact: true }).click();
    const button = (name: string) =>
      app.getByRole("button", { name, exact: true });
    const create = button("Trainingsplan erstellen");
    const skip = () => button("Überspringen").click();

    await app.getByRole("button", { name: /Plan mit Arnold/ }).click();

    // The health notice comes first and is required.
    await expect(app.getByText("Bevor wir anfangen")).toBeVisible();
    await expect(
      app.getByText("Pflicht", { exact: true }).first(),
    ).toBeVisible();
    const read = app.getByRole("checkbox", { name: "Ich habe das gelesen" });
    const adult = app.getByRole("checkbox", {
      name: "Ich bin mindestens 18 Jahre alt",
    });
    await read.check();
    await expect(
      app.getByText("Arnold erstellt Pläne erst ab 18."),
    ).toBeVisible();
    await audit(page, app, `v2-hinweis-unter-18-${theme}`);
    await adult.check();
    await expect(
      app.getByText("Arnold erstellt Pläne erst ab 18."),
    ).toHaveCount(0);
    await expect(app.getByRole("img", { name: "bestätigt" })).toBeVisible();
    await expect(read).toBeDisabled();
    await expect(create).toBeDisabled();
    await audit(page, app, `v2-hinweis-${theme}`);

    // The days in total are a required question of their own.
    await expect(app.getByText("Pflicht", { exact: true })).toHaveCount(1);
    await app
      .getByRole("radiogroup", { name: "Tage pro Woche insgesamt" })
      .getByRole("radio", { name: "4", exact: true })
      .click();
    await expect(app.getByRole("img", { name: "beantwortet" })).toBeVisible();

    // Strength: the new questions in their place.
    await app
      .getByRole("checkbox", { name: "Krafttraining", exact: true })
      .check();
    await button("Abnehmen").click();
    await button("Weiter").click();
    await arrived("Trainiert in den letzten 3 Monaten");
    await radio("Unregelmäßig");
    await arrived("Erfahrung insgesamt");
    await radio("1 bis 3 Jahre");
    await arrived("Letzte längere Pause");
    await radio("Keine");
    await arrived("Worauf liegt dein Fokus?");
    await skip();
    await arrived("Was willst du besonders ausbauen?");
    await skip();
    // Strength alone: the weekdays are voluntary, or "Meine Tage wechseln".
    await arrived("An welchen Tagen?");
    await expect(app.getByText("Freiwillig").first()).toBeVisible();
    const changing = button("Meine Tage wechseln");
    await changing.click();
    await expect(changing).toHaveAttribute("aria-pressed", "true");
    await expect(
      app.getByText("Du trainierst an wechselnden Tagen", { exact: false }),
    ).toBeVisible();
    // Strength alone: nothing more to ask, the count is the total.
    await expect(app.getByText("4 von 4 Tagen vergeben")).toBeVisible();
    await audit(page, app, `v2-wechselnde-tage-${theme}`);
    // A weekday tap goes back to fixed days.
    await button("Mo").click();
    await expect(changing).toHaveAttribute("aria-pressed", "false");
    await button("Mi").click();
    // The total stays the user's answer (Kevin 09.12.2026): the gap is named.
    await expect(app.getByText("2 von 4 Tagen vergeben")).toBeVisible();
    await expect(
      app.getByText("Du hast 2 von 4 Tagen gewählt", { exact: false }).first(),
    ).toBeVisible();
    // … and solved either way: two more weekdays, or two days in total.
    await app
      .getByRole("radiogroup", { name: "Tage pro Woche insgesamt" })
      .getByRole("radio", { name: "2", exact: true })
      .click();
    await expect(app.getByText("2 von 2 Tagen vergeben")).toBeVisible();
    await button("Weiter").click();
    await arrived("Minuten pro Training");
    await expect(
      app
        .getByRole("radiogroup", { name: "Minuten pro Training" })
        .getByRole("radio"),
    ).toHaveText(["30", "45", "60", "75", "90", "120"]);
    await radio("75");
    await arrived("Wo trainierst du?");
    await button("Studio").click();
    await button("Zuhause").click();
    await button("Weiter").click();

    // The equipment at home is required; "Keine Geräte" is an answer.
    await arrived("Welche Geräte hast du zuhause?");
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    const none = button("Keine Geräte");
    await expect(none).toHaveAttribute("aria-pressed", "false");
    await button("Kurzhanteln").click();
    await none.click();
    await expect(none).toHaveAttribute("aria-pressed", "true");
    await expect(button("Kurzhanteln")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await audit(page, app, `v2-geraete-zuhause-${theme}`);
    await button("Weiter").click();

    await arrived("Wo trainierst du an welchem Tag?");
    const day = (name: string) => app.getByRole("radiogroup", { name });
    await day("Montag").getByRole("radio", { name: "Studio" }).click();
    await day("Mittwoch").getByRole("radio", { name: "Zuhause" }).click();
    await audit(page, app, `v2-ort-je-tag-${theme}`);
    await button("Weiter").click();

    await arrived("Wie viele Minuten Cardio machst du bisher pro Woche?");
    await audit(page, app, `v2-ausdauer-${theme}`);
    await radio("60");
    await arrived("Wie sieht dein Alltag aus?");
    await skip();
    await arrived("Gibt es Bereiche, die du schonen willst?");
    await button("Sprunggelenk").click();
    await expect(button("Sprunggelenk")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await audit(page, app, `v2-schonen-${theme}`);
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await skip();
    await arrived("Gibt es Übungen, die du magst oder meidest?");
    await skip();
    // Strength alone has everything the server asks for.
    await expect(create).toBeEnabled();

    // Running: the weekdays decide the week; the long run is voluntary. Four
    // days in total again, strength has two of them.
    await app
      .getByRole("radiogroup", { name: "Tage pro Woche insgesamt" })
      .getByRole("radio", { name: "4", exact: true })
      .click();
    await app.getByRole("checkbox", { name: "Laufen", exact: true }).check();
    await button("Fit bleiben").click();
    await button("Weiter").click();
    await arrived("Läufe in den letzten 3 Monaten");
    await radio("Mehr als 10");
    await arrived("Erfahrung insgesamt");
    await radio("1 bis 3 Jahre");
    await arrived("An welchen Tagen möchtest du laufen?");
    // A run on a strength day is allowed and comes after the strength.
    await expect(
      app.getByText(
        "Ein Lauf an einem Krafttag kommt nach dem Krafttraining.",
        {
          exact: false,
        },
      ),
    ).toBeVisible();
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    await button("Di").click();
    await button("Fr").click();
    await expect(app.getByText("4 von 4 Tagen vergeben")).toBeVisible();
    await button("Weiter").click();
    await arrived("Wie lang darf dein langer Lauf höchstens sein?");
    const firm = app.getByRole("checkbox", { name: "Diese Grenze ist fest" });
    await expect(firm).toBeDisabled();
    await radio("90");
    await expect(firm).toBeEnabled();
    await firm.check();
    await audit(page, app, `v2-langer-lauf-${theme}`);
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await skip();

    // Every required answer is there.
    await expect(create).toBeEnabled();
    await audit(page, app, `v2-fertig-${theme}`);
    expect(errors).toEqual([]);
  });
