import { MIN_AGE_YEARS } from "../../src/shared/min-age";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type FrameLocator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { afterStep } from "./helpers";
import { open } from "./host";

/**
 * The setup, one question at a time: strength and running by taps alone, the
 * short main run first, then the voluntary questions under "Genauer machen"
 * (exercise preferences, place per day, the long run), on a 375 px phone,
 * light and dark. The two runs need an untouched account each, so the file
 * starts its own card servers (8870/8874; the new accounts are +1 and +3).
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
      { timeout: 30_000 },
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
  test(`the setup, one question at a time (${theme})`, async ({
    page,
    browserName,
  }) => {
    test.setTimeout(180_000);
    await page.emulateMedia({ colorScheme: theme });
    const { app, errors } = await open(
      page,
      `http://127.0.0.1:${first + account}`,
      `?tool=show_arnold_onboarding&theme=${theme}`,
    );
    await expect(app.locator("html")).toHaveAttribute("data-theme", theme);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");

    const question = (name: string) =>
      app.getByRole("heading", { level: 4, name, exact: true });
    /** The question is the only open one and stays in the window. */
    const shown = async (name: string) => {
      await expect(question(name)).toBeVisible();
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
    /** The new question is the only open one and has the focus. */
    const arrived = async (name: string) => {
      await expect(question(name)).toBeFocused();
      await shown(name);
      await afterStep(page);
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
      name: `Ich bin mindestens ${MIN_AGE_YEARS} Jahre alt`,
    });
    await read.check();
    await app
      .getByRole("checkbox", { name: "Ich stimme den Nutzungsbedingungen zu" })
      .check();
    await expect(button("Nutzungsbedingungen lesen")).toBeVisible();
    await expect(button("Datenschutzhinweis lesen")).toBeVisible();
    const tooYoung = app.getByText(
      `Arnold erstellt Pläne erst ab ${MIN_AGE_YEARS}.`,
    );
    await expect(tooYoung).toBeVisible();
    await audit(page, app, `v2-hinweis-zu-jung-${theme}`);
    await adult.check();
    await expect(tooYoung).toHaveCount(0);
    await expect(app.getByRole("img", { name: "bestätigt" })).toBeVisible();
    await expect(read).toBeDisabled();
    await expect(create).toBeDisabled();
    await audit(page, app, `v2-hinweis-${theme}`);

    // The health notice is the only required box; the days in total are no
    // question of their own any more.
    await expect(app.getByText("Pflicht", { exact: true })).toHaveCount(0);
    await expect(
      app.getByRole("radiogroup", { name: "Tage pro Woche insgesamt" }),
    ).toHaveCount(0);
    // Nothing to sharpen before an area is chosen.
    const more = app.getByRole("button", { name: /^Genauer machen/ });
    await expect(more).toHaveCount(0);

    // Strength: the short main run.
    await app
      .getByRole("checkbox", { name: "Krafttraining", exact: true })
      .check();
    await shown("Was ist dein Ziel?");
    await button("Abnehmen").click();
    await button("Weiter").click();
    // The focus muscles come up front: up to two, a third says why not.
    await arrived("Welche Muskeln sind dir besonders wichtig?");
    await expect(app.getByText("Freiwillig", { exact: true })).toHaveCount(2);
    await button("Brust").click();
    await button("Bizeps").click();
    await button("Po").click();
    await expect(
      app.getByText("Höchstens zwei. Tippe eine an, um sie abzuwählen."),
    ).toBeVisible();
    await expect(button("Po")).toHaveAttribute("aria-pressed", "false");
    await audit(page, app, `v2-fokus-${theme}`);
    await button("Bizeps").click();
    await button("Weiter").click();
    await arrived("Wie hast du in den letzten 3 Monaten trainiert?");
    await radio("Unregelmäßig");
    await arrived("Wie lange trainierst du schon?");
    await radio("1 bis 3 Jahre");
    await arrived("Wie lang war deine letzte längere Pause?");
    await radio("Keine");
    // The answers given stand above the open question, one line each.
    await arrived("An welchen Tagen trainierst du?");
    await expect(
      app.getByRole("button", { name: /^Fokus Brust/ }),
    ).toBeVisible();
    await expect(
      app.getByRole("button", { name: /^Pause Keine/ }),
    ).toBeVisible();
    // Weekdays, or "Meine Tage wechseln" with the days in total.
    const changing = button("Meine Tage wechseln");
    await changing.click();
    await expect(changing).toHaveAttribute("aria-pressed", "true");
    await app
      .getByRole("radiogroup", { name: "Tage pro Woche insgesamt" })
      .getByRole("radio", { name: "4", exact: true })
      .click();
    // Strength alone: nothing more to ask, the count is the total.
    await expect(app.getByText("4× Kraft, 3 Ruhetage")).toBeVisible();
    await audit(page, app, `v2-wechselnde-tage-${theme}`);
    // A weekday tap goes back to fixed days, and the total follows them.
    await button("Mo").click();
    await expect(changing).toHaveAttribute("aria-pressed", "false");
    await expect(
      app.getByRole("radiogroup", { name: "Tage pro Woche insgesamt" }),
    ).toHaveCount(0);
    await expect(app.getByText("1× Kraft, 6 Ruhetage")).toBeVisible();
    await button("Mi").click();
    await expect(app.getByText("2× Kraft, 5 Ruhetage")).toBeVisible();
    await button("Weiter").click();
    await arrived("Wie lang darf ein Training dauern?");
    await expect(
      app
        .getByRole("radiogroup", { name: "Minuten pro Training" })
        .getByRole("radio"),
    ).toHaveText([
      "30 Min.",
      "45 Min.",
      "60 Min.",
      "75 Min.",
      "90 Min.",
      "120 Min.",
    ]);
    await radio("75 Min.");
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

    await arrived("Gibt es Bereiche, die du schonen willst?");
    // Body data opens only after the user's click under the consent text.
    await expect(button("Sprunggelenk")).toHaveCount(0);
    await audit(page, app, `v2-einwilligung-${theme}`);
    await button("Einwilligen und angeben").click();
    await button("Sprunggelenk").click();
    await expect(button("Sprunggelenk")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await audit(page, app, `v2-schonen-${theme}`);
    await button("Weiter").click();
    await afterStep(page);

    // Strength alone has everything the plan needs: the area folds, done.
    await expect(button("Krafttraining aufklappen")).toBeVisible();
    await expect(app.getByRole("img", { name: "fertig" })).toBeVisible();
    await expect(create).toBeEnabled();

    // "Genauer machen": the voluntary questions that only sharpen the plan.
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "true");
    await expect(
      app.getByRole("heading", { level: 3, name: "Über dich" }),
    ).toBeVisible();
    await shown("Aktuelle Leistung");
    await audit(page, app, `v2-genauer-${theme}`);
    await skip();
    await arrived("Übungen, die du magst oder meidest");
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

    // Mixed places on fixed days: a place per day.
    await arrived("Wo trainierst du an welchem Tag?");
    const line = app.getByRole("button", {
      name: /^Übungen 2 mag ich, 1 meide ich/,
    });
    await expect(line).toBeVisible();
    const day = (name: string) => app.getByRole("radiogroup", { name });
    await day("Montag").getByRole("radio", { name: "Studio" }).click();
    await day("Mittwoch").getByRole("radio", { name: "Zuhause" }).click();
    await audit(page, app, `v2-ort-je-tag-${theme}`);
    await button("Weiter").click();
    await arrived("Wie sieht dein Alltag aus?");
    await skip();
    await afterStep(page);
    // Every voluntary question is passed: the lines stay, none is open.
    await expect(app.getByRole("heading", { level: 4 })).toHaveCount(0);
    await expect(
      app.getByRole("button", { name: /^Ort je Tag Mo Studio, Mi Zuhause/ }),
    ).toBeVisible();
    await expect(
      app.getByRole("button", { name: /^Alltag Übersprungen/ }),
    ).toBeVisible();
    await more.click();
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(create).toBeEnabled();

    // Running: the weekdays decide the week, and the days in total follow.
    await app.getByRole("checkbox", { name: "Laufen", exact: true }).check();
    await expect(create).toBeDisabled();
    await shown("Was ist dein Ziel?");
    await button("Fit bleiben").click();
    await button("Weiter").click();
    await arrived("Wie oft bist du in den letzten 3 Monaten gelaufen?");
    await expect(
      app
        .getByRole("radiogroup", {
          name: "Trainingsstand Laufen: letzte 3 Monate",
        })
        .getByRole("radio"),
    ).toHaveText(["Mehr als 10 Läufe", "Bis zu 10 Läufe", "Gar nicht"]);
    await radio("Mehr als 10 Läufe");
    await arrived("Wie lange läufst du schon?");
    await radio("1 bis 3 Jahre");
    await arrived("An welchen Tagen läufst du?");
    // A run on a strength day is allowed and comes after the strength.
    await expect(
      app.getByText("An einem Krafttag läufst du nach dem Krafttraining."),
    ).toBeVisible();
    await button("Weiter").click();
    await expect(app.getByText("Wähle mindestens eins")).toBeVisible();
    await button("Di").click();
    await button("Fr").click();
    await expect(
      app.getByText("2× Kraft, 2× Laufen, 3 Ruhetage"),
    ).toBeVisible();
    await button("Weiter").click();
    await arrived("Was ist dir wichtiger?");
    await audit(page, app, `v2-schwerpunkt-${theme}`);
    await radio("Beides gleich");
    await afterStep(page);
    // Every required answer is there; running folds as well.
    await expect(button("Laufen aufklappen")).toBeVisible();
    await expect(create).toBeEnabled();

    // The long run is voluntary and stands under "Genauer machen".
    await more.click();
    await shown("Dein längster Lauf in den letzten 4 Wochen");
    await audit(page, app, `v2-laengster-lauf-${theme}`);
    await radio("60 Min.");
    await arrived("Wie lang darf dein langer Lauf höchstens sein?");
    const firm = app.getByRole("checkbox", { name: "Nie länger als das" });
    await expect(firm).toBeDisabled();
    await radio("90 Min.");
    await expect(firm).toBeEnabled();
    await firm.check();
    await audit(page, app, `v2-langer-lauf-${theme}`);
    await button("Weiter").click();
    await arrived("Aktuelle Leistung");
    await skip();
    await expect(
      app.getByRole("button", { name: /^Langer Lauf 90 Min\., fest/ }),
    ).toBeVisible();

    await expect(create).toBeEnabled();
    await audit(page, app, `v2-fertig-${theme}`);
    expect(errors).toEqual([]);
  });
