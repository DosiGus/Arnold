import { test, expect, type FrameLocator, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { open } from "./host";

/**
 * The overview's offers and hints (W7-03c, ARN-WP) on the invented
 * history (8850 Chromium, 8860 WebKit), 375 px, light and dark: no Axe violation, a
 * "Nein" calls `decline_training_offer` with the offer id, a "Ja" the
 * prepared `create_plan_adjustment`.
 *
 * The server's review offers (`review_offers`) come from the invented history
 * itself. The watch offer, the week load and the rest hint need a plan with a
 * scaffold on a day with a planned unit and a week above its reference, which
 * the server only produces on certain days; so the test adds those three
 * invented fields to the overview's answer on the way to the card (the card
 * reads them like any other). The card shows one offer at a time, the watch
 * offer before the others, so the tests of a review offer leave that one out;
 * a no is not followed by the next offer. Writes never reach the server: the test records
 * the request and answers it.
 */
test.use({ viewport: { width: 375, height: 812 } });

const SHOTS = resolve("test-results/dashboard-offers");
mkdirSync(SHOTS, { recursive: true });

const READINESS = {
  offer_id: "2026-12-07:s-invented:lighter",
  kind: "lighter",
  groups: ["heart", "sleep"],
  message_de:
    "Ruhepuls und Schlaf liegen heute klar unter deinem üblichen Bereich. Möchtest du heute leichter trainieren?",
  apply: {
    tool: "create_plan_adjustment",
    input: { kind: "today", lighter: true, session_id: "s-invented" },
  },
};
const WEEK_LOAD = {
  week_start_local: "2026-12-07",
  sessions: [],
  week_load_au: 1580,
  known_share: 1,
  reference_load_au: 1200,
  ratio: 1.3,
  finding: "week_load_above_reference",
  low_weeks_in_row: 0,
};
const REST_HINT = {
  exercise_id: "ex-invented",
  kind: "short_rests",
  message_de: "Im Schnitt 60 statt 120 Sekunden Pause.",
};

type Call = { name: string; args: Record<string, unknown> };

/** Adds the invented fields to the overview and answers the writes itself. */
async function intercept(page: Page, watchOffer = true) {
  const calls: Call[] = [];
  const reviewIds: string[] = [];
  await page.route("**/mcp", async (route) => {
    const request = route.request();
    let body: { id?: number; method?: string; params?: Call & any } = {};
    try {
      body = JSON.parse(request.postData() ?? "{}");
    } catch {
      return route.continue();
    }
    const name = body.params?.name as string | undefined;
    if (
      name === "decline_training_offer" ||
      name === "create_plan_adjustment"
    ) {
      calls.push({ name, args: body.params?.arguments ?? {} });
      const result =
        name === "decline_training_offer"
          ? { structuredContent: { ok: true }, content: [] }
          : {
              isError: true,
              structuredContent: {
                ok: false,
                error: {
                  code: "NOT_AVAILABLE",
                  message: "Nicht im Test.",
                  retryable: false,
                },
              },
              content: [{ type: "text", text: "Nicht im Test." }],
            };
      return route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }),
      });
    }
    if (name !== "get_arnold_dashboard" && name !== "show_arnold_dashboard")
      return route.continue();
    // The page may close while the real answer is on its way.
    let response: Awaited<ReturnType<typeof route.fetch>>;
    let payload: { result?: { structuredContent?: Record<string, any> } };
    try {
      response = await route.fetch();
      payload = (await response.json()) as typeof payload;
    } catch {
      return;
    }
    const view = payload.result?.structuredContent;
    if (view) {
      if (watchOffer) view.readiness_offer = READINESS;
      else {
        // The one-time offer for old plans would come first as well.
        delete view.readiness_offer;
        delete view.plan_rules_offer;
      }
      view.week_load = WEEK_LOAD;
      view.rest_hint = REST_HINT;
      reviewIds.splice(
        0,
        reviewIds.length,
        ...(view.review_offers ?? []).map(
          (o: { offer_id: string }) => o.offer_id,
        ),
      );
    }
    return route
      .fulfill({
        response,
        contentType: "application/json",
        body: JSON.stringify(payload),
      })
      .catch(() => undefined);
  });
  return { calls, reviewIds };
}

/** The first review offer of the server (the kind depends on the day). */
const reviewCard = (app: FrameLocator) =>
  app
    .getByRole("region")
    .filter({ has: app.getByRole("button", { name: "Im Chat besprechen" }) })
    .filter({ has: app.getByRole("button", { name: "Nein danke" }) })
    .first();

const base = (name: string) =>
  `http://127.0.0.1:${name === "webkit" ? 8860 : 8850}`;

/** The same colour pairs of the library the layout test leaves out. */
const libraryColour = (html: string) =>
  /data-color="success"[^>]*data-variant="soft"/.test(html) ||
  /class="_TriggerText_/.test(html);

for (const theme of ["light", "dark"] as const) {
  for (const watchOffer of [true, false])
    test(`${watchOffer ? "watch" : "review"} offer and hints pass Axe at 375 px (${theme})`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
      await intercept(page, watchOffer);
      const { app, errors } = await open(
        page,
        base(info.project.name),
        `?theme=${theme}`,
      );
      // One offer at a time: the watch offer, or a review offer of the server.
      const watch = app.getByRole("region", { name: "Heute leichter?" });
      const review = reviewCard(app);
      await expect(watchOffer ? watch : review).toBeVisible();
      await expect(watchOffer ? review : watch).toHaveCount(0);
      await expect(
        app.getByText("Diese Woche ist deutlich voller als dein Plan."),
      ).toBeVisible();
      await expect(
        app.getByText("Deine Pausen sind meist kürzer als geplant."),
      ).toBeVisible();
      await app.locator("body").evaluate((body, dark) => {
        body.style.background = dark ? "#212121" : "#ffffff";
      }, theme === "dark");
      await page.waitForTimeout(600);
      const axe = await new AxeBuilder({ page })
        .include(["iframe", "body"])
        .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
        .analyze();
      const found = axe.violations.flatMap((v) =>
        v.nodes
          .filter((n) => !(v.id === "color-contrast" && libraryColour(n.html)))
          .map((n) => `${v.id}: ${n.html.slice(0, 200)} ${n.failureSummary}`),
      );
      expect(found).toEqual([]);
      expect(axe.passes.length).toBeGreaterThan(0);
      if (info.project.name !== "webkit")
        await page.locator("iframe").screenshot({
          path: `${SHOTS}/overview-${watchOffer ? "watch" : "review"}-${theme}.png`,
        });
      expect(errors).toEqual([]);
    });
}

test("a no on the watch offer declines it with its id", async ({
  page,
}, info) => {
  const { calls } = await intercept(page);
  const { app, errors } = await open(page, base(info.project.name));
  const offer = app.getByRole("region", { name: "Heute leichter?" });
  await offer.getByRole("button", { name: "Nein, wie geplant" }).click();
  await expect(offer).toHaveCount(0);
  // No other offer takes its place in this view.
  await expect(reviewCard(app)).toHaveCount(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.name).toBe("decline_training_offer");
  expect(calls[0]!.args).toMatchObject({ offer_id: READINESS.offer_id });
  expect(errors).toEqual([]);
});

test("a yes on the watch offer sends the prepared adjustment", async ({
  page,
}, info) => {
  const { calls } = await intercept(page);
  const { app } = await open(page, base(info.project.name));
  await app
    .getByRole("region", { name: "Heute leichter?" })
    .getByRole("button", { name: "Ja, leichter machen" })
    .click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]!.name).toBe("create_plan_adjustment");
  expect(calls[0]!.args).toMatchObject({
    kind: "today",
    lighter: true,
    session_id: "s-invented",
  });
  expect(typeof calls[0]!.args.request_id).toBe("string");
  expect(typeof calls[0]!.args.timezone).toBe("string");
});

test("a no on a review offer declines it with the server's offer id", async ({
  page,
}, info) => {
  const { calls, reviewIds } = await intercept(page, false);
  const { app, errors } = await open(page, base(info.project.name));
  const offer = reviewCard(app);
  await expect(offer).toBeVisible();
  const title = (await offer.getByRole("heading").textContent())!;
  await offer.getByRole("button", { name: "Nein danke" }).click();
  await expect(app.getByRole("region", { name: title })).toHaveCount(0);
  await expect(reviewCard(app)).toHaveCount(0);
  expect(calls).toHaveLength(1);
  expect(calls[0]!.name).toBe("decline_training_offer");
  expect(reviewIds).toContain(calls[0]!.args.offer_id);
  expect(errors).toEqual([]);
});

test("a yes on a review offer writes nothing: it goes to the chat", async ({
  page,
}, info) => {
  const { calls } = await intercept(page, false);
  const { app } = await open(page, base(info.project.name));
  await reviewCard(app)
    .getByRole("button", { name: "Im Chat besprechen" })
    .click();
  await page.waitForTimeout(300);
  expect(calls).toEqual([]);
});
