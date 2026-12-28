import { NOTICE } from "../helpers/health-notice";
import AxeBuilder from "@axe-core/playwright";
import { test, expect, type FrameLocator, type Page } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * The setup's plan proposal, edited in the card (OBP-006): a weight changed
 * and left open, Arnold's estimate, an exercise swapped, the order changed by
 * button and by dragging, then "Plan bestätigen". 375 px, light and dark, Axe.
 * Own card servers (8890 Chromium, 8894 WebKit); the new accounts are +1 and +3.
 */
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true });

const SHOTS = resolve("test-results/proposal-edit");
mkdirSync(SHOTS, { recursive: true });

let server: ChildProcess;
let first = 0;
test.beforeAll(async ({}, info) => {
  first = info.project.name === "webkit" ? 8894 : 8890;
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
  await page.waitForTimeout(400);
  await page
    .locator("iframe")
    .screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });
  const axe = await new AxeBuilder({ page })
    .include(["iframe", "body"])
    .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
    .analyze();
  expect(
    axe.violations.flatMap((v) =>
      v.nodes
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

type State = {
  plan: {
    plan_version_id: string;
    row_revision: number;
    sessions: {
      session_name: string;
      exercises: {
        plan_item_id: string;
        exercise_name: string;
        status: string;
        target_load_kg: number | null;
        target_sets?: number | null;
      }[];
    }[];
  } | null;
  session: { status: string };
};

const state = (page: Page) =>
  callTool(page, "get_onboarding_state") as Promise<unknown> as Promise<State>;

/** The active exercise names of the upper-body session, in order. */
const upper = async (page: Page) =>
  (await state(page))
    .plan!.sessions.find((s) => s.session_name === "Oberkörper")!
    .exercises.filter((e) => e.status === "active");

/** A proposal with an estimated, a later open and a bodyweight position. */
async function propose(
  page: Page,
  upperBody = [
    "bench-press",
    "dumbbell-shoulder-press",
    "lat-pulldown",
    "push-up",
  ],
) {
  const write = async (name: string, args: Record<string, unknown>) => {
    const res = await callTool(page, name, {
      request_id: crypto.randomUUID(),
      ...args,
    });
    expect(res, name).toBeDefined();
    return res;
  };
  await write("update_onboarding_profile", {
    profile: {
      path: "own_plan",
      person: { health_notice: NOTICE },
      training: {
        modules: { running: false, mobility: false, morning_routine: false },
        primary_goal: "muscle_gain",
        days_per_week: 2,
        session_minutes: 60,
        places: ["gym"],
        strength_background: { recent: "regular", years: "1to3" },
      },
    },
  });
  await write("request_onboarding_plan", {});
  const ex = (exercise_id: string) => ({
    exercise_id,
    target_sets: 3,
    rep_min: 8,
    rep_max: 12,
  });
  await write("submit_onboarding_plan_proposal", {
    name: "Ober/Unter",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Oberkörper",
        exercises: upperBody.map(ex),
      },
      { session_name: "Unterkörper", exercises: [ex("deadlift")] },
    ],
  });
  if (!upperBody.includes("lat-pulldown")) return;
  // The lat pulldown without a weight: "Gewicht offen".
  const s = await state(page);
  const lat = (await upper(page)).find((e) => e.exercise_name === "Latzug")!;
  await write("update_plan_draft", {
    plan_version_id: s.plan!.plan_version_id,
    expected_row_revision: s.plan!.row_revision,
    edits: [
      {
        type: "update_plan_exercise_targets",
        plan_item_id: lat.plan_item_id,
        targets: { target_load_kg: null },
      },
    ],
  });
}

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`the proposal's exercises are edited in the card (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme: theme });
    const base = `http://127.0.0.1:${first + account}`;
    const query = `?tool=show_arnold_onboarding&theme=${theme}`;
    await open(page, base, query);
    await propose(page);
    const { app, errors } = await open(page, base, query);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();

    // At rest: warm-up, pills, bodyweight, the hint about the open weight.
    await app.getByRole("button", { name: /Oberkörper/ }).click();
    const rows = app.getByRole("list", { name: "Übungen" });
    await expect(rows).toBeVisible();
    await expect(
      app.getByText(/^Aufwärmen: 5 Min\. locker, dann Bankdrücken \d+ × /),
    ).toBeVisible();
    const row = (name: string) =>
      rows.locator(":scope > li[data-row]").filter({ hasText: name });
    // The weights are plain text; everything else sits in the row's menu.
    // By touch, as on the phone: the trigger, then the action in the row's list.
    const choose = async (name: string, item: string) => {
      await rows.getByRole("button", { name: `Aktionen für ${name}` }).tap();
      await app
        .getByRole("list", { name: `Aktionen für ${name}` })
        .getByRole("button", { name: item, exact: true })
        .tap();
    };
    await expect(row("Bankdrücken")).toContainText(/≈ [\d,]+ kg/);
    await expect(row("Schulterdrücken")).toContainText(/≈ [\d,]+ kg je Hantel/);
    await expect(row("Latzug")).toContainText("Gewicht offen");
    await expect(
      rows.getByRole("button", { name: /^Aktionen für / }),
    ).toHaveCount(await rows.locator(":scope > li[data-row]").count());
    await expect(
      rows.getByText("Körpergewicht", { exact: true }),
    ).toBeVisible();
    await expect(rows.getByText("Langhantel · 3 × 8–12")).toBeVisible();
    await expect(
      app.getByText("Bei 1 Übung fehlt noch ein Gewicht."),
    ).toBeVisible();
    // No ids anywhere.
    expect(await app.locator("body").innerText()).not.toMatch(
      /[0-9a-f]{8}-[0-9a-f]{4}-/,
    );
    await rows.scrollIntoViewIfNeeded();
    await audit(page, app, `rest-${theme}`);

    // Every action does what its name says, and nothing else.
    await choose("Bankdrücken", "Übung wechseln");
    await expect(app.getByText("Ähnliche Übungen")).toBeVisible();
    await expect(app.getByRole("spinbutton")).toHaveCount(0);
    await expect(rows.locator("[data-selected]")).toHaveCount(0);
    await choose("Bankdrücken", "Gewicht ändern");
    await expect(
      app.getByRole("spinbutton", { name: "Gewicht für Bankdrücken" }),
    ).toBeVisible();
    await expect(app.getByText("Ähnliche Übungen")).toHaveCount(0);
    await expect(rows.locator("[data-selected]")).toHaveCount(0);
    await choose("Bankdrücken", "Sätze und Wiederholungen");
    await expect(
      app.getByRole("spinbutton", { name: "Sätze für Bankdrücken" }),
    ).toBeVisible();
    await expect(
      app.getByRole("spinbutton", { name: "Gewicht für Bankdrücken" }),
    ).toHaveCount(0);
    await app.getByRole("button", { name: "Abbrechen" }).tap();
    await choose("Bankdrücken", "Position tauschen");
    await expect(row("Bankdrücken")).toHaveAttribute("data-selected", "true");
    await expect(app.getByRole("spinbutton")).toHaveCount(0);
    await expect(app.getByText("Ähnliche Übungen")).toHaveCount(0);
    await app.getByRole("button", { name: "Fertig" }).tap();
    await expect(rows.locator("[data-selected]")).toHaveCount(0);
    expect((await upper(page))[0]!.exercise_name).toBe("Bankdrücken");

    // Arnold's own number taken over unchanged: the user's word, no "≈" left.
    const guess = (await upper(page))[0]!.target_load_kg;
    await choose("Bankdrücken", "Gewicht ändern");
    await app.getByRole("button", { name: "Übernehmen" }).click();
    await expect(row("Bankdrücken")).not.toContainText("≈");
    await expect(row("Schulterdrücken")).toContainText("≈");
    expect((await upper(page))[0]!.target_load_kg).toBe(guess);

    // Weight: the wheel two steps up, then taken over.
    const before = (await upper(page))[0]!.target_load_kg!;
    await choose("Bankdrücken", "Gewicht ändern");
    const wheel = app.getByRole("spinbutton", {
      name: "Gewicht für Bankdrücken",
    });
    await expect(wheel).toBeVisible();
    await audit(page, app, `weight-editor-${theme}`);
    await wheel.focus();
    await wheel.press("ArrowDown");
    await expect(wheel).toHaveAttribute("aria-valuenow", String(before - 2.5));
    await wheel.press("ArrowUp");
    await wheel.press("ArrowUp");
    await wheel.press("ArrowUp");
    await app.getByRole("button", { name: "Übernehmen" }).click();
    const set = before + 5;
    await expect(row("Bankdrücken")).toContainText(
      `${String(set).replace(".", ",")} kg`,
    );
    expect((await upper(page))[0]!.target_load_kg).toBe(set);

    // Left open: null, never 0.
    await choose("Schulterdrücken", "Gewicht ändern");
    await app.getByRole("button", { name: "Offen lassen" }).click();
    await expect(row("Schulterdrücken")).toContainText(
      "Gewicht offen je Hantel",
    );
    expect((await upper(page))[1]!.target_load_kg).toBeNull();
    await expect(
      app.getByText("Bei 2 Übungen fehlt noch ein Gewicht."),
    ).toBeVisible();

    // Arnold estimates both; the set weight stays.
    await app.getByRole("button", { name: /Arnold schätzen lassen/ }).click();
    await expect(app.getByText(/fehlt noch ein Gewicht/)).toHaveCount(0);
    await expect(row("Latzug")).toContainText(/≈ [\d,]+ kg/);
    expect((await upper(page))[0]!.target_load_kg).toBe(set);

    // Swap the lat pulldown for the first similar exercise.
    await choose("Latzug", "Übung wechseln");
    await expect(app.getByText("Ähnliche Übungen")).toBeVisible();
    await expect(rows.locator("li li button").first()).toBeVisible();
    // A machine or cable exercise: Arnold estimates its weight.
    const choice = rows
      .locator("li li button")
      .filter({ hasText: /Maschine|Kabelzug/ })
      .first();
    await expect(choice).toBeVisible();
    await audit(page, app, `swap-list-${theme}`);
    const picked = (await choice.innerText()).split("\n")[0]!.trim();
    await choice.click();
    await expect(
      rows.getByRole("button", { name: `Aktionen für ${picked}` }),
    ).toBeVisible();
    await expect(row(picked)).toContainText(/≈ [\d,]+ kg/);
    expect((await upper(page)).map((e) => e.exercise_name)).toContain(picked);

    // Order, first way: pick the bench press up, tap the place of the next row.
    const order = async () => (await upper(page)).map((e) => e.exercise_name);
    const start = await order();
    await choose("Bankdrücken", "Position tauschen");
    await expect(row("Bankdrücken")).toHaveAttribute("data-selected", "true");
    await app
      .getByRole("button", { name: `Hierhin verschieben: ${start[1]}` })
      .click();
    await expect.poll(async () => (await order())[1]).toBe("Bankdrücken");

    // Second way: drag the picked-up row, no press and hold, to the end.
    const names = await order();
    const held = row("Bankdrücken");
    const from = (await held.boundingBox())!;
    const last = rows.locator(":scope > li[data-row]").last();
    const to = (await last.boundingBox())!;
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2, to.y + to.height - 4, {
      steps: 8,
    });
    await expect(rows.locator("[data-marker]")).toHaveCount(1);
    await page.mouse.up();
    await expect
      .poll(order)
      .toEqual([...names.filter((n) => n !== "Bankdrücken"), "Bankdrücken"]);
    await app.getByRole("button", { name: "Fertig" }).click();
    await expect(rows.locator("[data-selected]")).toHaveCount(0);

    // Sets and repetitions: one set more.
    const bench = async () =>
      (await upper(page)).find((e) => e.exercise_name === "Bankdrücken")!;
    const sets = (await bench()).target_sets!;
    await choose("Bankdrücken", "Sätze und Wiederholungen");
    const setWheel = app.getByRole("spinbutton", {
      name: "Sätze für Bankdrücken",
    });
    await expect(setWheel).toBeVisible();
    await audit(page, app, `reps-editor-${theme}`);
    await setWheel.focus();
    await setWheel.press("ArrowUp");
    await app.getByRole("button", { name: "Übernehmen" }).click();
    await expect.poll(async () => (await bench()).target_sets).toBe(sets + 1);
    await expect(row("Bankdrücken")).toContainText(`${sets + 1} × `);

    // Confirm with the revision after all these edits; while one is saved
    // the button waits.
    const confirm = app.getByRole("button", { name: "Plan bestätigen" });
    await expect(app.getByText("speichert …")).toHaveCount(0);
    await expect(confirm).toHaveAttribute("aria-disabled", "false");
    await confirm.click();
    await expect(
      app.getByRole("heading", { name: "Mit der Garmin-Uhr trainieren" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`an exercise shows how it goes (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const base = `http://127.0.0.1:${first + account}`;
    const query = `?tool=show_arnold_onboarding&theme=${theme}`;
    await open(page, base, query);
    await propose(page, [
      "chest-press-machine",
      "rear-delt-raise",
      "overhead-press",
      "dumbbell-triceps-extension",
      "bench-press",
      "side-plank",
    ]);
    const loaded: string[] = [];
    page.on("request", (r) => {
      const path = new URL(r.url()).pathname;
      if (path.startsWith("/exercises/")) loaded.push(path);
    });
    const { app, errors } = await open(page, base, query);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");
    await app.getByRole("button", { name: /Oberkörper/ }).click();
    const rows = app.getByRole("list", { name: "Übungen" });
    const press = rows.getByRole("button", { name: "So geht Brustpresse" });
    await rows.scrollIntoViewIfNeeded();
    for (const still of await rows.locator("img").all()) {
      await still.scrollIntoViewIfNeeded();
      await expect(still).toHaveJSProperty("naturalWidth", 360);
    }
    await audit(page, app, `motion-rest-${theme}`);
    // The loops wait for a tap; the card opens with the small pictures only.
    expect(loaded.filter((p) => p.endsWith(".mp4"))).toEqual([]);

    await press.tap();
    await expect(press).toHaveAttribute("aria-expanded", "true");
    const loop = app.getByRole("button", {
      name: "Animation anhalten: Brustpresse",
    });
    await expect(loop).toBeVisible();
    await expect(
      rows.getByText("Brust, dazu Schultern und Trizeps"),
    ).toBeVisible();
    await audit(page, app, `motion-open-${theme}`);
    expect(new Set(loaded.filter((p) => p.endsWith(".mp4")))).toEqual(
      new Set(["/exercises/chest-press-machine.mp4"]),
    );
    await loop.tap();
    await expect(
      app.getByRole("button", { name: "Animation abspielen: Brustpresse" }),
    ).toBeVisible();

    // From here straight to a similar exercise, or back to the list.
    await rows.getByRole("button", { name: "Übung wechseln" }).tap();
    await expect(app.getByText("Ähnliche Übungen")).toBeVisible();
    await expect(app.locator("video")).toHaveCount(0);
    await rows.getByRole("button", { name: "Abbrechen" }).tap();
    await press.tap();
    // One at a time: the next picture closes this one.
    await rows.getByRole("button", { name: "So geht Seitstütz" }).tap();
    await expect(press).toHaveAttribute("aria-expanded", "false");
    await expect(app.locator("video")).toHaveCount(1);
    await rows.getByRole("button", { name: "Schließen" }).tap();
    await expect(app.locator("video")).toHaveCount(0);

    // In the list for swapping the picture shows an exercise first; the plan
    // changes only with the choice (Kevin 28.12.2026).
    await rows.getByRole("button", { name: "Aktionen für Bankdrücken" }).tap();
    await rows.getByRole("button", { name: "Übung wechseln" }).tap();
    await rows.getByRole("searchbox").fill("Kniebeuge");
    const look = rows.getByRole("button", {
      name: "So geht Kniebeugen",
      exact: true,
    });
    await look.tap();
    await expect(app.locator("video")).toHaveCount(1);
    await expect(look).toHaveAttribute("aria-expanded", "true");
    await audit(page, app, `swap-look-${theme}`);
    expect((await upper(page)).map((e) => e.exercise_name)).toContain(
      "Bankdrücken",
    );
    await rows.getByRole("button", { name: "Schließen" }).tap();
    await expect(app.locator("video")).toHaveCount(0);
    await look.tap();
    await rows.getByRole("button", { name: "Diese Übung nehmen" }).tap();
    await expect(
      rows.getByRole("button", { name: "Aktionen für Kniebeugen" }),
    ).toBeVisible();
    expect((await upper(page)).map((e) => e.exercise_name)).not.toContain(
      "Bankdrücken",
    );
    expect(errors).toEqual([]);
  });

for (const [theme, account] of [
  ["light", 1],
  ["dark", 3],
] as const)
  test(`a goal is added in the card (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme });
    const base = `http://127.0.0.1:${first + account}`;
    const query = `?tool=show_arnold_onboarding&theme=${theme}`;
    await open(page, base, query);
    await propose(page);
    const { app, errors } = await open(page, base, query);
    await app.locator("body").evaluate((body, dark) => {
      body.style.background = dark ? "#212121" : "#ffffff";
    }, theme === "dark");
    const goals = async () =>
      (
        (await callTool(page, "get_onboarding_state")) as unknown as {
          session: { profile: { training: { added_goals?: unknown[] } } };
        }
      ).session.profile.training.added_goals ?? [];
    const form = app.getByRole("group", { name: "Neues Ziel" });
    const add = app.getByRole("button", { name: "Ziel hinzufügen" });
    const save = form.getByRole("button", { name: "Ziel speichern" });

    // The plan's exercises stand there at once, the main lift first.
    await add.tap();
    const list = form.getByRole("list", { name: "Übungen für ein Ziel" });
    await expect(list.getByRole("button").first()).toContainText("Bankdrücken");
    await audit(page, app, `goal-exercises-${theme}`);
    await list.getByRole("button").first().tap();
    await expect(save).toBeDisabled();
    await form.getByRole("textbox", { name: "Zielwert" }).fill("102,5");
    await audit(page, app, `goal-value-${theme}`);
    await save.tap();
    await expect(form).toHaveCount(0);
    await expect(app.getByText("Bankdrücken: 102,5 kg")).toBeVisible();

    // Any other exercise through the search; body weight counts repetitions.
    await add.tap();
    await form.getByRole("searchbox").fill("Klimmzüge");
    await form
      .getByRole("list", { name: "Treffer" })
      .getByRole("button")
      .first()
      .tap();
    await form.getByRole("textbox", { name: "Zielwert" }).fill("0");
    await save.tap();
    await expect(form.getByRole("alert")).toContainText("über 0");
    await form.getByRole("textbox", { name: "Zielwert" }).fill("12");
    await save.tap();

    await add.tap();
    await form.getByRole("radio", { name: "Laufen" }).click();
    await form.getByRole("textbox", { name: "Zielwert" }).fill("25:00");
    await audit(page, app, `goal-run-${theme}`);
    await save.tap();
    await expect(app.getByText("5 km in 25:00")).toBeVisible();
    await expect.poll(async () => (await goals()).length).toBe(3);
    expect(await goals()).toContainEqual({
      kind: "exercise_load",
      exercise_id: "bench-press",
      target_value: 102.5,
    });
    await audit(page, app, `goal-listed-${theme}`);
    await app
      .getByRole("button", { name: "Bankdrücken: 102,5 kg entfernen" })
      .tap();
    await expect.poll(async () => (await goals()).length).toBe(2);
    expect(errors).toEqual([]);
  });
