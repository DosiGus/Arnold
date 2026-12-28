import AxeBuilder from "@axe-core/playwright";
import { test, expect, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { callTool } from "./helpers";
import { open } from "./host";
import { berlinToday, berlinYesterday } from "../fixtures/berlin-today";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { SETUP_REQUIRED_TEXT } from "../../src/server/onboarding/setup-gate";
import { planFixtureDataset } from "../../src/server/plan/fixture";
import { NOTICE } from "../helpers/health-notice";

/**
 * The card views (Skybridge web runtime) in the local test host (official
 * AppBridge, sandboxed iframe, no network): overview, its screens, one chat
 * card each for run, mobility and plan change, and the setup. Invented data.
 */
/** Each browser project has its own servers: a test's writes stay its own. */
let DEMO = "";
let NEW = "";
let PLAN = "";
let RUNS = "";
test.beforeEach(({}, info) => {
  const port = info.project.name === "webkit" ? 8860 : 8850;
  [DEMO, NEW, PLAN, RUNS] = [0, 1, 2, 3].map(
    (n) => `http://127.0.0.1:${port + n}`,
  ) as [string, string, string, string];
});
const SHOTS = resolve("test-results/skybridge");
mkdirSync(SHOTS, { recursive: true });

test.use({ viewport: { width: 420, height: 900 } });

const shot = (page: Page, name: string) =>
  page
    .locator("iframe")
    .screenshot({ path: `${SHOTS}/${name}.png`, animations: "disabled" });

async function overview(page: Page) {
  const opened = await open(page, DEMO);
  await expect(
    opened.app.getByRole("heading", { name: "Dein Überblick" }),
  ).toBeVisible();
  return opened;
}

test("overview shows week, goals and records", async ({ page }) => {
  const { app, errors } = await overview(page);
  await expect(app.getByRole("heading", { name: "Diese Woche" })).toBeVisible();
  await expect(app.getByRole("heading", { name: "Ziele" })).toBeVisible();
  await expect(app.getByRole("heading", { name: "Rekorde" })).toBeVisible();
  await shot(page, "overview");
  expect(errors).toEqual([]);
});

test("records show strength and running", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: "Alle Rekorde ansehen" }).click();
  await expect(app.getByRole("heading", { name: "Rekorde" })).toBeVisible();
  await expect(app.getByText("Demo Bankdrücken").first()).toBeVisible();
  await expect(app.getByText(/5 km/).first()).toBeVisible();
  await shot(page, "records");
  expect(errors).toEqual([]);
});

test("a new goal is stored and listed", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: "Ziel hinzufügen" }).click();
  // The overview has a heading "Ziele" too: wait for the goals screen.
  await expect(
    app.getByRole("textbox", { name: "Heutiges Körpergewicht" }),
  ).toBeVisible();
  await app.getByRole("button", { name: "Ziel hinzufügen" }).click();
  await app.getByText("Übung, Körpergewicht oder Laufen wählen").click();
  await app.getByRole("option", { name: "Laufen", exact: true }).click();
  await app.getByRole("radio", { name: "10 km" }).click();
  await app.getByRole("textbox", { name: "Zielwert" }).fill("52:00");
  await shot(page, "goals-new");
  await app.getByRole("button", { name: "Ziel speichern" }).click();
  await expect(app.getByRole("button", { name: /10 km.*52:00/ })).toBeVisible();
  await shot(page, "goals");
  expect(errors).toEqual([]);
});

test("progress shows strength and running series", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app
    .getByRole("button", { name: "Trainingsentwicklung ansehen" })
    .click();
  await expect(app.getByText(/geschätztes 1RM/)).toBeVisible();
  const series = app.getByRole("radiogroup", { name: "Auswertung" });
  await series.getByRole("radio", { name: "km", exact: true }).click();
  await expect(app.getByText("Laufkilometer pro Woche")).toBeVisible();
  await shot(page, "progress-run-distance");
  await series.getByRole("radio", { name: "Tempo" }).click();
  await expect(app.getByText("Lauftempo (Wochenschnitt)")).toBeVisible();
  await expect(app.getByText(/\d:\d\d \/km/).first()).toBeVisible();
  await shot(page, "progress-run-pace");
  expect(errors).toEqual([]);
});

test("the plan marks the exercise of a goal", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: /Trainingsplan/ }).click();
  await app
    .getByRole("button", { expanded: false })
    .filter({ hasText: /Übung/ })
    // Not a row of the weekly sets, which opens its exercises too.
    .filter({ hasNotText: /Übungen zeigen/ })
    .first()
    .click();
  await expect(
    app.getByText(/Ziel 100 kg · \d+ % geschafft/).first(),
  ).toBeVisible();
  await expect(app.getByLabel("Zielübung").first()).toBeVisible();
  await shot(page, "plan-goal");
  expect(errors).toEqual([]);
});

test("health data shows the watch values", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: "Gesundheit" }).click();
  await expect(app.getByRole("heading", { name: /Gesundheit/ })).toBeVisible();
  await shot(page, "health");
  expect(errors).toEqual([]);
});

test("settings open and go back", async ({ page }) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: "Einstellungen" }).click();
  await expect(
    app.getByRole("heading", { name: "Einstellungen" }),
  ).toBeVisible();
  await shot(page, "settings");
  expect(errors).toEqual([]);
});

test("run chat card opens on today's run", async ({ page }) => {
  const { app, errors } = await open(
    page,
    DEMO,
    "?tool=show_arnold_run&card=run_today",
  );
  await expect(app.getByRole("heading").first()).toContainText(/lauf/i);
  await shot(page, "card-run");
  expect(errors).toEqual([]);
});

test("mobility chat card opens", async ({ page }) => {
  const { app, errors } = await open(
    page,
    DEMO,
    "?tool=show_arnold_mobility&card=mobility_today",
  );
  await expect(
    app.getByRole("heading", { name: "Mobility heute" }),
  ).toBeVisible();
  await shot(page, "card-mobility");
  expect(errors).toEqual([]);
});

test("plan change card activates only on the click", async ({ page }) => {
  // Not /host: leaving it while it connects aborts its calls, which WebKit
  // reports as errors of the page opened next.
  await page.goto(`${DEMO}/health`);
  type Ctx = {
    active_plan_version_id: string;
    plan: {
      row_revision: number;
      sessions: { session_id: string }[];
    };
  };
  const context = (id?: string) =>
    callTool(
      page,
      "get_plan_editor_context",
      id ? { plan_version_id: id } : {},
    ) as Promise<Ctx>;
  const before = (await context()).active_plan_version_id;
  const created = (await callTool(page, "create_plan_version", {
    request_id: "sky-draft",
    source_plan_version_id: before,
  })) as { result: { plan: { version: { plan_version_id: string } } } };
  const draftId = created.result.plan.version.plan_version_id;
  const draft = (await context(draftId)).plan;
  const ids = draft.sessions.map((s) => s.session_id);
  const updated = (await callTool(page, "update_plan_draft", {
    request_id: "sky-reorder",
    plan_version_id: draftId,
    expected_row_revision: draft.row_revision,
    edits: [{ type: "reorder_sessions", session_ids: [...ids].reverse() }],
  })) as { ok: boolean };
  expect(updated.ok).toBe(true);

  const { app, errors } = await open(page, DEMO, "?card=plan_change");
  const apply = app.getByRole("button", { name: "Übernehmen", exact: true });
  await expect(apply).toBeVisible();
  await shot(page, "card-plan-change");
  expect((await context()).active_plan_version_id).toBe(before);
  await apply.click();
  await expect(apply).toHaveCount(0);
  await expect
    .poll(async () => (await context()).active_plan_version_id)
    .toBe(draftId);
  expect(errors).toEqual([]);
});

test("the training card asks for the effort after the last set and Arnold uses the answer", async ({
  page,
}) => {
  const { app, errors } = await open(page, DEMO, "?card=today");
  const exercise = app.locator("section").first();
  const question = exercise.getByRole("group", {
    name: /Wie viele wären noch gegangen\?/,
  });
  const rows = exercise.getByRole("listitem");
  await expect(rows.first()).toBeVisible();
  // Read the session's name only once the card shows its sets: before that
  // the first heading can still be the one of the loading card.
  const session = await app
    .getByRole("heading", { level: 2 })
    .first()
    .innerText();
  // The first exercise of the session comes with Arnold's warm-up sets,
  // whenever Arnold has some for it (none for a bodyweight exercise). Which
  // session is due depends on what was trained before.
  const due = (
    (await callTool(page, "get_next_workout", {})) as {
      proposals: {
        session_name: string;
        exercises: { warmup?: unknown[] }[];
      }[];
    }
  ).proposals.find((p) => p.session_name === session)!;
  await expect(exercise.getByText(/^Aufwärmen: \d+.* kg × \d+/)).toHaveCount(
    due.exercises[0]!.warmup?.length ? 1 : 0,
  );
  const count = await rows.count();
  for (let i = 0; i < count; i++) {
    // Asked only once the last set is done.
    await expect(question).toHaveCount(0);
    const fields = rows.nth(i).getByRole("textbox");
    if ((await fields.count()) === 2) await fields.first().fill("100");
    await fields.last().fill("5");
    await rows.nth(i).getByRole("checkbox").click();
  }
  await expect(question).toBeVisible();
  const plenty = question.getByRole("button", { name: "3 oder mehr" });
  await plenty.click();
  await expect(plenty).toHaveAttribute("aria-pressed", "true");
  await shot(page, "training-effort");
  await app.getByRole("button", { name: "Training beenden" }).click();
  await expect(app.getByText("Training gespeichert.")).toBeVisible();
  type Context = {
    proposals: {
      session_name: string;
      exercises: { progression?: { effort: string | null } }[];
    }[];
  };
  await expect
    .poll(async () => {
      const context = (await callTool(page, "get_next_workout", {})) as Context;
      return context.proposals.find((p) => p.session_name === session)
        ?.exercises[0]?.progression?.effort;
    })
    .toBe("easy");
  expect(errors).toEqual([]);
});

test("a finished training stays on screen and counts for today", async ({
  page,
}) => {
  const { app, errors } = await open(page, DEMO, "?card=today");
  const title = app.getByRole("heading", { level: 2 }).first();
  await expect(app.getByRole("textbox").first()).toBeVisible();
  const session = await title.innerText();
  await app.getByRole("textbox").first().fill("100");
  await app.getByRole("textbox").nth(1).fill("5");
  await app.getByRole("checkbox").first().click();
  await app.getByRole("button", { name: "Training beenden" }).click();
  await expect(app.getByText("Training gespeichert.")).toBeVisible();
  await page.waitForTimeout(500);
  await expect(title).toHaveText(session);
  await expect(app.getByText("1 Übung · 1 Satz")).toBeVisible();
  // The overview was read again; the card still names the saved session.
  await app.getByRole("button", { name: "Zum Dashboard" }).click();
  await expect(app.getByText("Krafttraining · 1 Arbeitssatz")).toBeVisible();
  await expect(app.getByText(session, { exact: true })).toBeVisible();
  // The recap of this training stays until the user dismisses it.
  const recap = app.getByRole("region", {
    name: "Rückblick auf dein Training",
  });
  await expect(recap).toContainText(`Geschafft: ${session}`);
  await shot(page, "after-training");
  await recap.getByRole("button", { name: "Verstanden" }).click();
  await expect(recap).toHaveCount(0);
  await expect
    .poll(
      async () =>
        (
          (await callTool(page, "get_arnold_dashboard", {})) as {
            recap?: unknown;
          }
        ).recap ?? null,
    )
    .toBeNull();
  expect(errors).toEqual([]);
});

type Proposals = {
  proposals: {
    plan_version_id: string;
    session_id: string;
    session_name: string;
  }[];
};
const today = (page: Page) =>
  callTool(
    page,
    "get_next_workout",
    {},
  ) as Promise<unknown> as Promise<Proposals>;
const savedToday = () => ({
  request_id: crypto.randomUUID(),
  workout_date_local: berlinToday(),
  timezone: "Europe/Berlin",
});

test("an unusual value and a second training are asked about", async ({
  page,
}) => {
  const { app, errors } = await open(page, DEMO, "?card=today");
  // An exercise that is trained with a weight, not with bodyweight.
  const weights = app.getByRole("textbox", { name: /Satz 1 Gewicht$/ });
  await expect(weights.first()).toBeVisible();
  const values = await weights.evaluateAll((inputs) =>
    inputs.map((i) => (i as HTMLInputElement).value),
  );
  const found = weights.nth(values.findIndex((v) => v !== ""));
  const set = (await found.getAttribute("aria-label"))!.replace(
    / Gewicht$/,
    "",
  );
  const weight = app.getByRole("textbox", { name: `${set} Gewicht` });
  const finish = app.getByRole("button", { name: "Training beenden" });
  await weight.fill("800");
  await app.getByRole("textbox", { name: `${set} Wiederholungen` }).fill("5");
  await app
    .locator("li")
    .filter({
      has: app.getByRole("textbox", { name: `${set} Gewicht` }),
    })
    .getByRole("checkbox")
    .click();
  await finish.click();
  await expect(
    app.getByText(/Ungewöhnlich hoch: 800 kg/).first(),
  ).toBeVisible();
  await shot(page, "ask-unusual");
  await app.getByRole("button", { name: "Wert ändern" }).click();
  await weight.fill("100");
  // The chat saves the same session meanwhile.
  const shown = await app
    .getByRole("heading", { level: 2 })
    .first()
    .innerText();
  const next = (await today(page)).proposals.find(
    (p) => p.session_name === shown,
  );
  // Without confirm_duplicate: on a day the invented history already has
  // this session, the call is refused and that training is the saved one.
  // Either way exactly one is stored, so replacing it can be offered.
  await callTool(page, "log_workout", {
    ...savedToday(),
    plan_version_id: next!.plan_version_id,
    session_id: next!.session_id,
  });
  await finish.click();
  await expect(app.getByText(/ist für heute schon gespeichert/)).toBeVisible();
  await shot(page, "ask-duplicate");
  await expect(
    app.getByRole("button", { name: "Zusätzlich speichern" }),
  ).toBeVisible();
  await app.getByRole("button", { name: "Gespeichertes ersetzen" }).click();
  await expect(app.getByText("Training gespeichert.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("an open training is discarded after a second tap", async ({ page }) => {
  await open(page, DEMO, "?card=today");
  const [next] = (await today(page)).proposals;
  // Yesterday's: one of today would simply go on.
  const started = await callTool(page, "start_workout", {
    ...savedToday(),
    workout_date_local: berlinYesterday(),
    session_name: next!.session_name,
    plan_version_id: next!.plan_version_id,
    session_id: next!.session_id,
  });
  // With a set in it: an empty one is passed over without a question.
  const logged = await callTool(page, "log_workout_sets", {
    request_id: crypto.randomUUID(),
    workout_id: started.result.workout.workout_id,
    sets: [
      {
        exercise_id: "bench-press",
        set_type: "working",
        reps: 5,
        reps_basis: "total",
        load_kg: 60,
        load_basis: "total",
        implement_count: 1,
        execution_mode: "bilateral_simultaneous",
        side: "both",
      },
    ],
  });
  expect(logged.ok, JSON.stringify(logged.error)).toBe(true);
  const { app, errors } = await open(page, DEMO, "?card=today");
  await app.getByRole("button", { name: "Offenes verwerfen" }).click();
  await shot(page, "discard-open");
  await app.getByRole("button", { name: "Wirklich verwerfen?" }).click();
  await expect(app.getByRole("textbox").first()).toBeVisible();
  await expect(app.getByText(/offenes Training/)).toHaveCount(0);
  // The chat hears of it, next to the new training that stands there now.
  const context = page.locator("#host-context");
  await expect(context).toContainText(
    `Training ${next!.session_name} vom ${berlinYesterday()} verworfen`,
  );
  await expect(context).toContainText("0 von");
  expect(errors).toEqual([]);
});

test("ticked sets are there again after a reload; the training can be thrown away", async ({
  page,
}) => {
  const first = await open(page, DEMO, "?card=today");
  const row = (app: typeof first.app) => app.getByRole("listitem").first();
  await row(first.app).getByRole("textbox").first().fill("20");
  await row(first.app).getByRole("textbox").last().fill("6");
  await row(first.app).getByRole("checkbox").click();
  await expect(
    first.app.getByText("Abgehakte Sätze sind gespeichert."),
  ).toBeVisible();
  const { app, errors } = await open(page, DEMO, "?card=today");
  await expect(row(app).getByRole("checkbox")).toBeChecked();
  await expect(row(app).getByRole("textbox").last()).toHaveValue("6");
  await shot(page, "training-again");
  const context = page.locator("#host-context");
  await expect(context).toContainText("nicht noch einmal eintragen");
  await app.getByRole("button", { name: "Training verwerfen" }).click();
  await app.getByRole("button", { name: "Wirklich verwerfen?" }).click();
  await expect(
    app.getByRole("heading", { name: "Dein Überblick" }),
  ).toBeVisible();
  // Back on the overview the chat still knows: thrown away, nothing counts.
  await expect(context).toContainText("verworfen, seine Sätze zählen nicht");
  await expect(context).not.toContainText("nicht noch einmal eintragen");
  expect(errors).toEqual([]);
});

for (const width of [375, 320])
  test(`a tick reacts next to its box, and only for its own set (${width} px)`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { app } = await open(page, DEMO, "?card=today");
    const ticks = app.getByRole("checkbox", { name: /^Satz erledigt/ });
    await expect(ticks.nth(2)).toBeVisible();
    const areas = await ticks.first().evaluate((first) =>
      [...first.closest("ul")!.querySelectorAll('[role="checkbox"]')].map(
        (tick) => {
          tick.scrollIntoView({ block: "center" });
          const box = tick.getBoundingClientRect();
          const x = box.x + box.width / 2;
          const y = box.y + box.height / 2;
          const reach = (dx: number, dy: number) => {
            let n = 0;
            while (
              n < 60 &&
              tick.contains(
                document.elementFromPoint(x + dx * (n + 1), y + dy * (n + 1)),
              )
            )
              n++;
            return n;
          };
          return {
            width: reach(-1, 0) + reach(1, 0) + 1,
            height: reach(0, -1) + reach(0, 1) + 1,
          };
        },
      ),
    );
    expect(areas.length).toBeGreaterThan(1);
    for (const area of areas) {
      expect(area.width).toBeGreaterThanOrEqual(44);
      expect(area.height).toBeGreaterThanOrEqual(38);
      // Not into the next set, 40 px further down.
      expect(area.height).toBeLessThanOrEqual(41);
    }
  });

test("a stored set is corrected and discarded in the history", async ({
  page,
}) => {
  const { app, errors } = await open(page, DEMO, "?card=history");
  await app.locator("button[aria-expanded]").first().click();
  await app.getByRole("button", { name: "Satz korrigieren" }).click();
  const editor = app.getByRole("group", { name: /korrigieren$/ });
  const reps = editor.getByRole("textbox", { name: /Wiederholungen$/ });
  await expect(reps.first()).toBeVisible();
  const count = await reps.count();
  await reps.first().fill("3");
  await shot(page, "set-edit");
  await editor.getByRole("button", { name: /^Speichern/ }).click();
  await expect(editor.getByRole("button", { name: /^Speichern/ })).toHaveCount(
    0,
  );
  await expect(reps.first()).toHaveValue("3");
  const discard = editor
    .getByRole("button", { name: /^Satz entfernen/ })
    .last();
  await discard.click();
  await expect(reps).toHaveCount(count);
  await editor.getByRole("button", { name: /^Wirklich entfernen/ }).click();
  await expect(reps).toHaveCount(count - 1);
  expect(errors).toEqual([]);
});

test("a body weight entry is discarded after a second tap", async ({
  page,
}) => {
  const { app, errors } = await overview(page);
  await app.getByRole("button", { name: "Ziel hinzufügen" }).click();
  await app.getByRole("textbox", { name: "Heutiges Körpergewicht" }).fill("99");
  await app.getByRole("button", { name: "Eintragen" }).click();
  await expect(app.getByText(/99 kg/).first()).toBeVisible();
  await app.getByRole("button", { name: "Letzten Eintrag verwerfen" }).click();
  await app.getByRole("button", { name: "Wirklich verwerfen?" }).click();
  await expect(app.getByText(/99 kg/)).toHaveCount(0);
  await shot(page, "weight-discarded");
  expect(errors).toEqual([]);
});

test("the overview names a running adjustment and opens it", async ({
  page,
}) => {
  // A page of the same origin without a card, to call tools from.
  await page.goto(`${PLAN}/health`);
  const created = (await callTool(page, "create_plan_adjustment", {
    request_id: "sky-adjust",
    timezone: "Europe/Berlin",
    kind: "range",
    start_date_local: berlinToday(),
    end_date_local: berlinToday(),
    sessions_per_week: 1,
    minutes_per_session: 30,
    reason: "Urlaub",
  })) as {
    result: {
      plan_adjustment: {
        adjustment: { plan_adjustment_id: string; row_revision: number };
      };
    };
  };
  const { adjustment } = created.result.plan_adjustment;
  const confirmed = (await callTool(page, "confirm_plan_adjustment", {
    request_id: "sky-adjust-yes",
    plan_adjustment_id: adjustment.plan_adjustment_id,
    expected_row_revision: adjustment.row_revision,
  })) as { ok: boolean };
  expect(confirmed.ok).toBe(true);

  const { app, errors } = await open(page, PLAN);
  await expect(app.getByText(/^Anpassung auf Zeit bis /)).toBeVisible();
  await shot(page, "overview-adjustment");
  await app.getByRole("button", { name: "Anpassung ansehen" }).click();
  await expect(app.getByRole("heading", { name: "Urlaub" })).toBeVisible();
  await expect(app.getByRole("button", { name: "Absagen" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("the overview card of a new account shows the setup", async ({ page }) => {
  const server = createHttpApp({
    workoutRuntime: createFixtureOnboarding({
      dataset: newTrackerDataset("trk_card_new"),
    }),
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((ready) => server.once("listening", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // The fixture has no account and never refuses; a real account not set up
    // does, and ChatGPT shows the card of the refused tool all the same.
    await page.route(`${base}/mcp`, async (route) => {
      const asked = route.request().postDataJSON() as {
        id?: number;
        params?: { name?: string };
      } | null;
      if (!/^(show|get)_arnold_dashboard$/.test(asked?.params?.name ?? ""))
        return route.continue();
      await route.fulfill({
        json: {
          jsonrpc: "2.0",
          id: asked!.id,
          result: {
            isError: true,
            content: [{ type: "text", text: SETUP_REQUIRED_TEXT }],
            _meta: {
              arnold: {
                code: "SETUP_REQUIRED",
                retryable: false,
                recovery: "finish_setup",
              },
            },
          },
        },
      });
    });
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_dashboard",
    );
    const start = app.getByRole("button", { name: /Plan mit Arnold/ });
    await expect(start).toBeVisible();
    await expect(app.getByText(/lässt sich gerade nicht laden/)).toHaveCount(0);
    await shot(page, "setup-from-overview");
    await start.click();
    await expect(
      app.getByRole("heading", { name: "Dein Training" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    server.close();
  }
});

test("the setup starts on a new account", async ({ page }) => {
  const { app, errors } = await open(page, NEW, "?tool=show_arnold_onboarding");
  await shot(page, "setup-welcome");
  await app.getByRole("button", { name: /Plan mit Arnold/ }).click();
  await expect(
    app.getByRole("heading", { name: "Dein Training" }),
  ).toBeVisible();
  // Nothing is chosen for the user.
  const area = app.getByRole("checkbox", {
    name: "Krafttraining",
    exact: true,
  });
  await expect(area).not.toBeChecked();
  await expect(area).toBeEnabled();
  await expect(
    app.getByText("Es fehlt noch: mindestens ein Bereich"),
  ).toBeVisible();
  await shot(page, "setup-no-area");
  await area.check();
  const answered = (text: string) => app.getByText(text, { exact: true });
  // Above: the answers the plan cannot do without (6); in the area: the
  // strength questions of the main run, the voluntary ones included (8).
  await expect(answered("0 von 6")).toBeVisible();
  await expect(answered("Frage 1 von 8")).toBeVisible();
  await app.getByRole("button", { name: "Muskeln aufbauen" }).click();
  await app.getByRole("button", { name: "Weiter", exact: true }).click();
  await expect(answered("1 von 6")).toBeVisible();
  await expect(answered("Frage 2 von 8")).toBeVisible();
  await shot(page, "setup-profile");
  const back = app.getByRole("button", { name: "Eine Seite zurück" });
  await back.click();
  await expect(
    app.getByRole("button", { name: /Plan mit Arnold/ }),
  ).toBeVisible();
  // The first page has nothing to go back to.
  await expect(back).toHaveCount(0);
  await shot(page, "setup-back");
  // Choosing again leads on, with the answers kept.
  await app.getByRole("button", { name: /Plan mit Arnold/ }).click();
  await expect(answered("1 von 6")).toBeVisible();
  // The area is folded when the page was built anew, else still open.
  const kept = app.getByRole("button", { name: /^Ziel Muskeln/ });
  const unfold = app.getByRole("button", { name: "Krafttraining aufklappen" });
  await expect(kept.or(unfold)).toBeVisible();
  if (await unfold.isVisible()) await unfold.click();
  await expect(kept).toBeVisible();
  await expect(back).toBeVisible();
  await shot(page, "setup-profile-back");
  expect(errors).toEqual([]);
});

test("running goals stay selected and open while profile saves are queued", async ({
  page,
}) => {
  const { app, errors } = await open(page, NEW, "?tool=show_arnold_onboarding");
  const start = app.getByRole("button", { name: /Plan mit Arnold/ });
  if (await start.isVisible()) await start.click();
  const running = app.getByRole("checkbox", { name: "Laufen", exact: true });
  await expect(running).not.toBeChecked();

  let releaseModuleSave!: () => void;
  let releaseGoalsSave!: () => void;
  const moduleSave = new Promise<void>((resolve) => {
    releaseModuleSave = resolve;
  });
  const goalsSave = new Promise<void>((resolve) => {
    releaseGoalsSave = resolve;
  });
  let moduleSent = false;
  let goalsSent = false;
  await page.route(`${NEW}/mcp`, async (route) => {
    if (route.request().method() === "POST") {
      const { params } = route.request().postDataJSON() ?? {};
      if (params?.name === "update_onboarding_profile") {
        const training = params.arguments?.profile?.training;
        if (training?.modules?.running) {
          moduleSent = true;
          await moduleSave;
        }
        if (training?.run?.aims) {
          goalsSent = true;
          await goalsSave;
        }
      }
    }
    await route.continue();
  });

  try {
    await running.check();
    await expect.poll(() => moduleSent).toBe(true);
    const fit = app
      .getByRole("group", { name: "Hauptziel Laufen" })
      .getByRole("button", { name: "Fit bleiben" });
    await fit.click();
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    // Let the goal's debounced save queue behind the still-blocked module save.
    await page.waitForTimeout(400);
    releaseModuleSave();
    await expect.poll(() => goalsSent).toBe(true);
    expect(await fit.getAttribute("aria-pressed")).toBe("true");

    // A multiple choice stays open; a tap elsewhere changes nothing.
    await app.getByRole("heading", { name: "Dein Training" }).click();
    await expect(fit).toBeVisible();
    releaseGoalsSave();
    await expect
      .poll(async () => {
        const state = await callTool(page, "get_onboarding_state");
        return state?.session.profile.training.run?.aims;
      })
      .toEqual(["fitness"]);
    await expect(fit).toHaveAttribute("aria-pressed", "true");
    expect(errors).toEqual([]);
  } finally {
    releaseModuleSave();
    releaseGoalsSave();
  }
});

test("current performance is set with wheels, without a keyboard", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 800 });
  // Every strength question of the main run answered: the performance is
  // voluntary and stands under "Genauer machen".
  await page.goto(`${NEW}/health`);
  await callTool(page, "show_arnold_onboarding");
  const saved = await callTool(page, "update_onboarding_profile", {
    request_id: crypto.randomUUID(),
    profile: {
      path: "arnold_plan",
      training: {
        modules: {
          strength: true,
          running: false,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "muscle_gain",
        days_per_week: 3,
        training_days: ["mon", "wed", "fri"],
        session_minutes: 60,
        places: ["gym"],
        strength_background: { recent: "regular", years: "1to3" },
      },
    },
  });
  expect(saved?.ok, JSON.stringify(saved?.error)).toBe(true);
  const { app, errors } = await open(page, NEW, "?tool=show_arnold_onboarding");
  const area = app.getByRole("checkbox", {
    name: "Krafttraining",
    exact: true,
  });
  await expect(area).toBeChecked();
  // An area ticked earlier starts folded, and so does "Genauer machen".
  const title = app.getByRole("heading", { name: "Aktuelle Leistung" });
  await expect(title).toHaveCount(0);
  const more = app.getByRole("button", { name: /^Genauer machen/ });
  await expect(more).toHaveAttribute("aria-expanded", "false");
  await more.click();
  // The first voluntary question of strength is the open one.
  await expect(title).toBeVisible();
  await app.getByRole("button", { name: /^Kniebeuge/ }).click();
  await expect(app.getByRole("textbox", { name: /Kniebeuge/ })).toHaveCount(0);
  const kg = app.getByRole("spinbutton", { name: "Kniebeuge: Gewicht" });
  await expect(kg).toHaveAttribute("aria-valuenow", "60");
  await kg.press("ArrowUp");
  await expect(kg).toHaveAttribute("aria-valuenow", "62.5");
  // A scroll, as a swipe ends, moves the figure too.
  await kg.evaluate((e) => (e.scrollTop += 36 * 4));
  await expect(kg).toHaveAttribute("aria-valuenow", "72.5");
  // One row on and back before the card draws again: the marked row is the
  // one in the middle (Kevin 28.12.2026).
  await kg.evaluate(async (e) => {
    for (const by of [36, -36]) {
      e.scrollTop += by;
      e.dispatchEvent(new Event("scroll"));
    }
    await new Promise((done) => setTimeout(done, 600));
  });
  await expect(kg).toHaveAttribute("aria-valuenow", "72.5");
  expect(await kg.evaluate((e) => Math.round(e.scrollTop / 36))).toBe(28);
  const reps = app.getByRole("spinbutton", {
    name: "Kniebeuge: Wiederholungen",
  });
  await reps.press("ArrowDown");
  await expect(reps).toHaveAttribute("aria-valuenow", "4");
  await shot(page, "setup-wheels");
  const axe = await new AxeBuilder({ page })
    .include(["iframe", "[role=spinbutton]"])
    .analyze();
  expect(axe.violations).toEqual([]);
  await app.getByRole("button", { name: "Übernehmen" }).click();
  await expect(
    app.getByRole("button", { name: /^Kniebeuge 72,5 kg × 4/ }),
  ).toBeVisible();
  // The next empty lift opens by itself.
  await expect(
    app.getByRole("spinbutton", { name: "Kreuzheben: Gewicht" }),
  ).toBeVisible();
  const stored = async () =>
    (await callTool(page, "get_onboarding_state"))?.session.profile;
  await expect
    .poll(async () => JSON.stringify(await stored()))
    .toContain('"squat":{"kg":72.5,"reps":4}');
  await app.getByRole("button", { name: /^Kniebeuge/ }).click();
  await app.getByRole("button", { name: "Entfernen" }).click();
  await expect
    .poll(async () => JSON.stringify(await stored()))
    .not.toContain('"squat"');
  expect(errors).toEqual([]);
});

// Last in the file: it moves another session to the front of the plan.
test("a bodyweight exercise has no weight field and is stored", async ({
  page,
}) => {
  const { app, errors } = await open(page, DEMO);
  // The session with the pull-ups becomes the one the card proposes. A new
  // plan version keeps the rotation, so reordering does not do it: the
  // sessions before it are stored as done until the pull-ups are due.
  const { proposals } = (await callTool(page, "get_next_workout", {})) as {
    proposals: {
      plan_version_id: string;
      session_id: string;
      exercises: { conventions: { load_basis: string } }[];
    }[];
  };
  const pull = proposals.find((p) =>
    p.exercises.some((e) => e.conventions.load_basis === "bodyweight_only"),
  )!.session_id;
  const due = async () =>
    (
      (await callTool(page, "get_arnold_dashboard", {})) as {
        home: { next_session: { session_id: string } | null };
      }
    ).home.next_session!.session_id;
  for (let i = 0; i < proposals.length; i++) {
    const next = await due();
    if (next === pull) break;
    const session = proposals.find((p) => p.session_id === next)!;
    await callTool(page, "log_workout", {
      ...savedToday(),
      plan_version_id: session.plan_version_id,
      session_id: session.session_id,
      confirm_duplicate: true,
    });
  }
  expect(await due()).toBe(pull);

  await open(page, DEMO, "?card=today");
  const reps = app.getByRole("textbox", {
    name: /Klimmzüge Satz 1 Wiederholungen$/,
  });
  await expect(reps).toBeVisible();
  await expect(
    app.getByRole("textbox", { name: /Klimmzüge Satz \d+ Gewicht$/ }),
  ).toHaveCount(0);
  await reps.fill("8");
  await app.locator("li").filter({ has: reps }).getByRole("checkbox").click();
  await shot(page, "bodyweight-set");
  await app.getByRole("button", { name: "Training beenden" }).click();
  // After an earlier test this session is already saved today.
  const stored = app.getByText("Training gespeichert.");
  const again = app.getByRole("button", { name: "Zusätzlich speichern" });
  await expect(stored.or(again)).toBeVisible();
  if (await again.isVisible()) await again.click();
  await expect(stored).toBeVisible();
  expect(errors).toEqual([]);
});

// After the other setup tests: it takes the new account to the watch step.
test("every setup step leads back until the setup is finished", async ({
  page,
}) => {
  await open(page, NEW);
  const write = async (name: string, args: Record<string, unknown>) => {
    const res = await callTool(page, name, {
      request_id: crypto.randomUUID(),
      ...args,
    });
    expect(res, name).toBeDefined();
  };
  await write("update_onboarding_profile", {
    profile: {
      path: "arnold_plan",
      person: { health_notice: NOTICE },
      training: {
        modules: {
          running: false,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "muscle_gain",
        days_per_week: 3,
        session_minutes: 60,
        places: ["gym"],
        strength_background: { recent: "regular", years: "1to3" },
      },
    },
  });
  await write("build_onboarding_plan", {});

  const { app, errors } = await open(page, NEW, "?tool=show_arnold_onboarding");
  const back = app.getByRole("button", { name: "Eine Seite zurück" });
  const proposal = app.getByRole("heading", { name: "Dein Planvorschlag" });
  const toPlan = app.getByRole("button", { name: "Zurück zum Planvorschlag" });
  const watch = app.getByRole("heading", {
    name: "Mit der Garmin-Uhr trainieren",
  });
  await expect(proposal).toBeVisible();
  // Plan → answers → start, and to the own plan from there.
  await back.click();
  await expect(toPlan).toBeVisible();
  await back.click();
  await app.getByRole("button", { name: /Eigenen Plan/ }).click();
  await expect(
    app.getByRole("heading", { name: "Dein eigener Plan" }),
  ).toBeVisible();
  await shot(page, "setup-own-plan-back");
  await toPlan.click();
  // Watch step → plan, which then needs a new confirmation.
  await app.getByRole("button", { name: "Plan bestätigen" }).click();
  await expect(watch).toBeVisible();
  await shot(page, "setup-watch-back");
  await back.click();
  await expect(proposal).toBeVisible();
  await app.getByRole("button", { name: "Plan bestätigen" }).click();
  await app
    .getByRole("button", {
      name: /Ich habe die App schon|Arnold ist installiert/,
    })
    .click();
  await back.click();
  await expect(watch).toBeVisible();
  // Only now is the setup finished; nothing leads back any more.
  await app
    .getByRole("button", { name: /Ohne Uhr weiter|Später einrichten/ })
    .click();
  await expect(
    app.getByRole("heading", { name: "Du bist startklar" }),
  ).toBeVisible();
  await expect(back).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("strength can be deselected; the plan is then runs only", async ({
  page,
}) => {
  const { app, errors } = await open(
    page,
    RUNS,
    "?tool=show_arnold_onboarding",
  );
  await app.getByRole("button", { name: /Plan mit Arnold/ }).click();
  const strength = app.getByRole("checkbox", {
    name: "Krafttraining",
    exact: true,
  });
  await expect(strength).not.toBeChecked();
  // The only chosen area can be unticked again, and ticked again.
  await strength.check();
  await strength.uncheck();
  await expect(strength).not.toBeChecked();
  await expect(
    app.getByText("Es fehlt noch: mindestens ein Bereich"),
  ).toBeVisible();
  await strength.check();
  await app.getByRole("checkbox", { name: "Laufen", exact: true }).check();
  await strength.uncheck();
  await expect(strength).not.toBeChecked();
  // The questions about strength sessions are gone.
  await expect(
    app.getByRole("button", { name: /^Krafttraining (auf|zu)klappen$/ }),
  ).toHaveCount(0);
  const state = () =>
    callTool(page, "get_onboarding_state") as Promise<unknown> as Promise<{
      session: {
        profile: { training: { modules?: unknown; run?: unknown } };
      };
    }>;
  const write = async (name: string, args: Record<string, unknown>) => {
    const res = (await callTool(page, name, {
      request_id: crypto.randomUUID(),
      ...args,
    })) as { ok?: boolean; error?: { message: string } } | undefined;
    expect(res, name).toBeDefined();
    expect(res?.error?.message, name).toBeUndefined();
  };
  await expect
    .poll(async () => (await state()).session.profile.training.modules)
    .toMatchObject({ strength: false, running: true });
  // The chat stores an answer the open card has not read; the card's next tap
  // on running must keep it.
  const background = { recent: "gt10", years: "1to3" };
  await write("update_onboarding_profile", {
    profile: {
      person: { health_notice: NOTICE },
      training: { run: { background } },
    },
  });
  await app
    .getByRole("group", { name: "Hauptziel Laufen" })
    .getByRole("button", { name: "Fit bleiben" })
    .click();
  // The card saves after a pause: nothing below may run before that.
  await expect
    .poll(async () => (await state()).session.profile.training.run)
    .toEqual({ aims: ["fitness"], background });
  await shot(page, "setup-no-strength");
  await write("update_onboarding_profile", {
    profile: {
      training: { days_per_week: 3, run: { weekdays: ["tue", "thu", "sun"] } },
    },
  });
  await write("build_onboarding_plan", {});

  await open(page, RUNS, "?tool=show_arnold_onboarding");
  const confirm = app.getByRole("button", { name: "Plan bestätigen" });
  await expect(confirm).toBeEnabled();
  await shot(page, "setup-runs-plan");
  await confirm.click();
  await app
    .getByRole("button", { name: /Ohne Uhr weiter|Später einrichten/ })
    .click();
  await expect(
    app.getByRole("heading", { name: "Du bist startklar" }),
  ).toBeVisible();
  await app.getByRole("button", { name: "Dashboard" }).click();
  await expect(
    app.getByRole("button", { name: "Laufwoche planen" }),
  ).toBeVisible();
  await shot(page, "dashboard-runs-only");
  expect(errors).toEqual([]);
});

test("the Arnold card creates and rebuilds the v2 draft without sending a chat message", async ({
  page,
}) => {
  const server = createHttpApp({
    allowedHosts: ["127.0.0.1"],
    workoutRuntime: createFixtureOnboarding({
      dataset: newTrackerDataset("trk_card_build"),
    }),
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((ready) => server.once("listening", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await page.goto(`${base}/health`);
    await callTool(page, "show_arnold_onboarding", {});
    const saved = await callTool(page, "update_onboarding_profile", {
      request_id: crypto.randomUUID(),
      profile: {
        path: "arnold_plan",
        person: {
          health_notice: NOTICE,
        },
        training: {
          modules: {
            strength: true,
            running: false,
            mobility: false,
            morning_routine: false,
          },
          primary_goal: "muscle_gain",
          training_days: ["mon"],
          session_minutes: 30,
          places: ["gym"],
          strength_background: {
            recent: "irregular",
            years: "lt1",
            pause: "none",
          },
        },
      },
    });
    expect(saved?.ok).toBe(true);
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    const state = () => callTool(page, "get_onboarding_state");
    const initialId = (await state()).plan.plan_version_id;
    await app.getByRole("button", { name: "Neu erstellen" }).click();
    await expect
      .poll(async () => (await state()).plan?.plan_version_id)
      .not.toBe(initialId);
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    await expect(page.locator("#host-messages li")).toHaveCount(0);
    expect((await state()).plan.status).toBe("draft");
    expect(errors).toEqual([]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

// OBP-008: the wait for the plan. A server of its own, so the other setup
// tests keep their accounts; the card's clock is moved forward.
for (const theme of ["light", "dark"] as const) {
  test(`the waiting card says what is known (${theme})`, async ({ page }) => {
    const server = createHttpApp({
      allowedHosts: ["127.0.0.1"],
      allowedOrigins: [],
      workoutRuntime: createFixtureOnboarding({
        dataset: newTrackerDataset(
          planFixtureDataset("empty").config.tracker_id,
        ),
      }),
    }).listen(0, "127.0.0.1");
    try {
      await new Promise((ready) => server.once("listening", ready));
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      await page.setViewportSize({ width: 375, height: 800 });
      await page.goto(`${base}/health`);
      await callTool(page, "show_arnold_onboarding", {});
      await callTool(page, "update_onboarding_profile", {
        request_id: crypto.randomUUID(),
        profile: {
          path: "arnold_plan",
          person: { health_notice: NOTICE },
          training: {
            modules: {
              running: false,
              mobility: false,
              morning_routine: false,
            },
            primary_goal: "muscle_gain",
            days_per_week: 3,
            session_minutes: 60,
            places: ["gym"],
            strength_background: { recent: "regular", years: "1to3" },
          },
        },
      });
      await callTool(page, "request_onboarding_plan", {
        request_id: crypto.randomUUID(),
      });

      await page.clock.install();
      const { app, errors } = await open(
        page,
        base,
        `?tool=show_arnold_onboarding&theme=${theme}`,
      );
      // The heading stays; only the line under it changes.
      const heading = app.getByRole("heading", {
        name: "Deine Angaben werden ausgewertet …",
      });
      const handing = app.getByText(
        "Unser Algorithmus berechnet den auf dich zugeschnittenen Trainingsplan",
      );
      const writing = app.getByText(
        "Dein Plan nimmt Form an: Übungen und Startgewichte werden zugeordnet",
      );
      const notStarted = app.getByText(
        "Die Planerstellung hat noch nicht begonnen.",
      );
      const slow = app.getByText("Das dauert länger als sonst.");
      const again = app.getByRole("button", { name: "Noch einmal anfragen" });
      const sent = page.locator("#host-messages li");
      const audit = async (name: string) => {
        await shot(page, `${name}-${theme}`);
        // The tips fade in: measure colours without the fade (CI caught one).
        await page.emulateMedia({ reducedMotion: "reduce" });
        const axe = await new AxeBuilder({ page })
          .include(["iframe", "main"])
          .analyze();
        expect(axe.violations).toEqual([]);
        expect(
          await app
            .locator("html")
            .evaluate((e) => e.scrollWidth - e.clientWidth),
        ).toBeLessThanOrEqual(0);
      };

      await expect(heading).toBeVisible();
      await expect(handing).toBeVisible();
      // The card is transparent: paint the chat's background behind it.
      await app.locator("body").evaluate((body, dark) => {
        body.style.background = dark ? "#212121" : "#ffffff";
      }, theme === "dark");
      await expect(again).toHaveCount(0);
      await page.clock.runFor(20_000);
      await expect(notStarted).toBeVisible();
      await audit("setup-waiting-no-start");

      await again.click();
      await expect(sent).toHaveText([
        "Erstelle bitte den Trainingsplan aus meinen Angaben und zeige ihn in der Arnold-Plankarte.",
      ]);
      await expect(again).toHaveCount(0);

      // ChatGPT reads the answers; the next read of the card shows it.
      await callTool(page, "get_onboarding_brief", {});
      await page.clock.runFor(2_500);
      await expect(writing).toBeVisible();
      await page.clock.runFor(25_000);
      await expect(again).toHaveCount(0);
      await audit("setup-waiting-started");
      await page.clock.runFor(50_000);
      await expect(slow).toBeVisible();
      await expect(again).toBeVisible();
      await audit("setup-waiting-slow");

      await page.emulateMedia({ reducedMotion: "reduce" });
      await expect(heading).toHaveCSS("animation-name", "none");
      expect(errors).toEqual([]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
}
