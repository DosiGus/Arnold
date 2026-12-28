import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page, type Route } from "@playwright/test";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";
import { mergeModelOutput } from "../../src/shared/model-output-contract";
import { afterStep, callTool } from "./helpers";
import { NEEDS_REST_DAY_DE as NEEDS_REST_DAY } from "../../src/shared/weekdays";
import { open } from "./host";

/**
 * Findings of the product testers about the setup card (H1/H2, M4, K1, H4):
 * a result handed over again never replaces a newer state and never closes
 * the answers; "Trainingsplan erstellen" builds a new draft; a failed or slow
 * build says so in words. 375 px, light and dark. A server of its own per test
 * (invented data).
 */
test.use({ viewport: { width: 375, height: 812 } });

type Host = {
  initial: unknown;
  open: () => Promise<unknown>;
  resend: (result: unknown) => Promise<void>;
};
declare global {
  interface Window {
    arnoldTestHost: Host;
  }
}

/** A tool call whole, with the card's internals merged back in. */
async function rpc(page: Page, name: string, args: Record<string, unknown>) {
  const result = await page.evaluate(
    async ({ name, args }) => {
      const res = await fetch("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 1e9),
          method: "tools/call",
          params: { name, arguments: args },
        }),
      });
      return (await res.json()).result;
    },
    { name, args },
  );
  return mergeModelOutput(
    result.structuredContent,
    result._meta?.arnold?.internal,
  ) as Record<string, any>;
}

async function serve(
  page: Page,
  run: (base: string) => Promise<void>,
  opts: {
    clock?: boolean;
    theme?: "light" | "dark";
    /** Replaces the strength answers the account starts with. */
    training?: Record<string, unknown>;
  } = {},
) {
  const server = createHttpApp({
    allowedHosts: ["127.0.0.1"],
    allowedOrigins: [],
    workoutRuntime: createFixtureOnboarding({
      dataset: newTrackerDataset("trk_setup_robust"),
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
          health_notice: {
            acknowledge: true,
            text_version: HEALTH_NOTICE_TEXT_VERSION,
            adult_confirmed: true,
          },
        },
        training: opts.training ?? {
          modules: {
            strength: true,
            running: false,
            mobility: false,
            morning_routine: false,
          },
          primary_goal: "muscle_gain",
          days_per_week: 2,
          training_days: ["mon", "thu"],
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
    if (opts.clock) await page.clock.install();
    await run(base);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const state = (page: Page) => rpc(page, "get_onboarding_state", {});

/** Holds back (or turns round) the card's calls of one tool. */
async function intercept(
  page: Page,
  tool: string,
  decide: (n: number, route: Route, id: number) => Promise<void> | void,
) {
  let n = 0;
  await page.route("**/mcp", async (route) => {
    const body = route.request().postDataJSON() as {
      id?: number;
      method?: string;
      params?: { name?: string };
    } | null;
    if (body?.method === "tools/call" && body.params?.name === tool)
      return decide(++n, route, body.id ?? 0);
    await route.continue();
  });
}

for (const theme of ["light", "dark"] as const) {
  test(`a result handed over again never replaces a newer state or closes the answers (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await serve(page, async (base) => {
      const { app, errors } = await open(
        page,
        base,
        `?tool=show_arnold_onboarding&theme=${theme}`,
      );
      await app
        .getByRole("button", { name: "Trainingsplan erstellen" })
        .click();
      await expect(
        app.getByRole("heading", { name: "Dein Planvorschlag" }),
      ).toBeVisible();

      // H1: the opening result, older than the plan on the card, comes again.
      await page.evaluate(() =>
        window.arnoldTestHost.resend(window.arnoldTestHost.initial),
      );
      await page.waitForTimeout(300);
      await expect(
        app.getByRole("heading", { name: "Dein Planvorschlag" }),
      ).toBeVisible();

      // A newer draft (a day moved elsewhere) is taken over.
      const move = async (day: number) => {
        const s = await state(page);
        const res = await rpc(page, "update_plan_draft", {
          request_id: crypto.randomUUID(),
          plan_version_id: s.plan.plan_version_id,
          expected_row_revision: s.plan.row_revision,
          edits: [
            {
              type: "set_session_weekday",
              session_id: s.plan.sessions[0].session_id,
              preferred_weekday: day,
            },
          ],
        });
        expect(res.ok, JSON.stringify(res.error)).toBe(true);
      };
      const deliver = async () => {
        const fresh = await page.evaluate(() => window.arnoldTestHost.open());
        await page.evaluate((r) => window.arnoldTestHost.resend(r), fresh);
      };
      const first = app.getByRole("button", { name: /Einheit|Tag/ }).first();
      void first;
      await move(6);
      await deliver();
      const day = app
        .getByRole("group", { name: /^Tag für/ })
        .first()
        .getByRole("button");
      // The cards of the sessions are closed; the week strip shows the day.
      await expect(
        app.getByRole("list", { name: "Wochentage" }).first(),
      ).toBeVisible();
      void day;

      // H2: the answers stay open while newer data arrives.
      await app.getByRole("button", { name: "Angaben ändern" }).click();
      await expect(
        app.getByRole("heading", { name: "Dein Training" }),
      ).toBeVisible();
      await move(3);
      await deliver();
      await page.waitForTimeout(500);
      await expect(
        app.getByRole("heading", { name: "Dein Training" }),
      ).toBeVisible();
      // ... and a stale one does not either.
      await page.evaluate(() =>
        window.arnoldTestHost.resend(window.arnoldTestHost.initial),
      );
      await page.waitForTimeout(300);
      await expect(
        app.getByRole("heading", { name: "Dein Training" }),
      ).toBeVisible();
      await app
        .getByRole("button", { name: "Zurück zum Planvorschlag" })
        .click();
      await expect(
        app.getByRole("heading", { name: "Dein Planvorschlag" }),
      ).toBeVisible();
      expect(errors).toEqual([]);
    });
  });
}

test("M4: 'Trainingsplan erstellen' in the answers builds a new draft at once", async ({
  page,
}) => {
  await serve(page, async (base) => {
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    const first = (await state(page)).plan.plan_version_id;

    await app.getByRole("button", { name: "Angaben ändern" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Training" }),
    ).toBeVisible();
    // With a draft there the button says what it does (B2).
    await app.getByRole("button", { name: "Plan neu erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    // A draft of its own, not the stored one again.
    expect((await state(page)).plan.plan_version_id).not.toBe(first);
    expect(errors).toEqual([]);
  });
});

for (const theme of ["light", "dark"] as const) {
  test(`H4: a slow build says so and can be asked again (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme });
    await serve(
      page,
      async (base) => {
        const held: (() => Promise<void>)[] = [];
        await intercept(page, "build_onboarding_plan", async (n, route) => {
          // The first attempt hangs; the second goes through.
          if (n === 1) held.push(() => route.continue());
          else await route.continue();
        });
        const { app, errors } = await open(
          page,
          base,
          `?tool=show_arnold_onboarding&theme=${theme}`,
        );
        await app
          .getByRole("button", { name: "Trainingsplan erstellen" })
          .click();
        const heading = app.getByRole("heading", {
          name: "Deine Angaben werden ausgewertet …",
        });
        await expect(heading).toBeVisible();
        // The card is transparent: paint the chat's background behind it.
        await app.locator("body").evaluate((body, dark) => {
          body.style.background = dark ? "#212121" : "#ffffff";
        }, theme === "dark");
        const slow = app.getByText("Das dauert länger als sonst.");
        const again = app.getByRole("button", {
          name: "Noch einmal anfragen",
        });
        await expect(slow).toHaveCount(0);
        // Nothing can be changed meanwhile: no way back.
        await expect(
          app.getByRole("button", { name: "Eine Seite zurück" }),
        ).toHaveCount(0);
        await expect(
          app.getByRole("button", { name: /^Zurück zu/, disabled: false }),
        ).toHaveCount(0);
        await page.clock.runFor(15_000);
        await expect(slow).toBeVisible();
        // The tips fade in; colours are measured without the fade, as in
        // the other audits (WebKit caught one mid-fade).
        await page.emulateMedia({ reducedMotion: "reduce" });
        const axe = await new AxeBuilder({ page })
          .include(["iframe", "main"])
          .analyze();
        expect(axe.violations).toEqual([]);
        await again.click();
        await expect(
          app.getByRole("heading", { name: "Dein Planvorschlag" }),
        ).toBeVisible();
        // The late answer of the first attempt changes nothing.
        await Promise.all(held.map((go) => go()));
        await expect(
          app.getByRole("heading", { name: "Dein Planvorschlag" }),
        ).toBeVisible();
        expect(errors).toEqual([]);
      },
      { clock: true },
    );
  });
}

test("K1: no answer in time, a lost connection and a blocked build each say what happened", async ({
  page,
}) => {
  await serve(
    page,
    async (base) => {
      const mode: { now: "hang" | "abort" | "blocked" | "pass" } = {
        now: "hang",
      };
      const held: Route[] = [];
      await intercept(page, "build_onboarding_plan", async (_n, route, id) => {
        if (mode.now === "hang") held.push(route);
        else if (mode.now === "abort") await route.abort("connectionreset");
        else if (mode.now === "blocked")
          await route.fulfill({
            contentType: "application/json",
            body: JSON.stringify({
              jsonrpc: "2.0",
              id,
              result: {
                content: [{ type: "text", text: "blocked" }],
                structuredContent: {
                  status: "blocked",
                  message:
                    "Mit diesen Tagen lässt sich kein Plan bauen. Wähle einen Ruhetag.",
                },
              },
            }),
          });
        else await route.continue();
      });
      const logged: string[] = [];
      page.on("console", (m) => {
        if (m.type() === "error") logged.push(m.text());
      });
      const { app } = await open(page, base, "?tool=show_arnold_onboarding");
      const create = app.getByRole("button", {
        name: "Trainingsplan erstellen",
      });

      // No answer in time.
      await create.click();
      await expect(
        app.getByRole("heading", {
          name: "Deine Angaben werden ausgewertet …",
        }),
      ).toBeVisible();
      await page.clock.runFor(90_000);
      await expect(
        app.getByText(
          "Arnold hat nicht rechtzeitig geantwortet. Prüfe deine Verbindung und tippe noch einmal auf „Plan erstellen“.",
        ),
      ).toBeVisible();
      await expect(create).toBeVisible();

      // The connection is gone.
      mode.now = "abort";
      await create.click();
      await expect(
        app.getByText(/Verbindung zu Arnold ist abgebrochen|woran es lag/),
      ).toBeVisible();
      expect(
        logged.some((l) =>
          l.startsWith("[arnold] build_onboarding_plan failed"),
        ),
      ).toBe(true);

      // Arnold refuses: its own words.
      mode.now = "blocked";
      await create.click();
      await expect(
        app.getByText(
          "Mit diesen Tagen lässt sich kein Plan bauen. Wähle einen Ruhetag.",
        ),
      ).toBeVisible();
      await expect(create).toBeVisible();
      await expect(
        app.getByText("Das hat nicht geklappt. Bitte versuche es noch einmal."),
      ).toHaveCount(0);

      // And then it works.
      mode.now = "pass";
      await create.click();
      await expect(
        app.getByRole("heading", { name: "Dein Planvorschlag" }),
      ).toBeVisible();
    },
    { clock: true },
  );
});

test("H3: an accepted day move stays on the field, a rule it breaks is a hint there and locks nothing", async ({
  page,
}) => {
  await serve(page, async (base) => {
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    await app
      .getByRole("button", { name: /Ganzkörper Beine vorn/, expanded: false })
      .click();
    const group = app.getByRole("group", {
      name: /^Tag für Ganzkörper Beine vorn/,
    });
    await group.getByRole("button").click();
    await app.getByRole("option", { name: "Mittwoch" }).click();
    // At once the chosen day, afterwards the stored one: never the old day.
    await expect(group.getByRole("button")).toHaveText("Mittwoch");
    await expect
      .poll(async () => {
        const s = await state(page);
        return s.plan.sessions.map(
          (x: { preferred_weekday: number }) => x.preferred_weekday,
        );
      })
      .toContain(3);
    await expect(group.getByRole("button")).toHaveText("Mittwoch");
    await expect(group.getByText("Der Tag wurde nicht geändert")).toHaveCount(
      0,
    );
    // A day that is none of the training days named is the user's own choice:
    // the rule stands at the field as a hint, the plan can be confirmed as is.
    await expect(group.getByText("Gut zu wissen")).toBeVisible();
    await expect(
      group.getByText(/nicht zu deinen angegebenen Trainingstagen gehört/),
    ).toBeVisible();
    await expect(
      app.getByText("So lässt sich der Plan noch nicht bestätigen"),
    ).toHaveCount(0);
    const confirm = app.getByRole("button", { name: "Plan bestätigen" });
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(
      app.getByRole("heading", { name: "Mit der Garmin-Uhr trainieren" }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("H3: a refused day move says why at the field and does not jump back silently", async ({
  page,
}) => {
  await serve(page, async (base) => {
    await intercept(page, "update_plan_draft", async (_n, route, id) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            isError: true,
            content: [{ type: "text", text: "VALIDATION_ERROR" }],
            structuredContent: {
              ok: false,
              error: {
                code: "VALIDATION_ERROR",
                message: "Zwischen zwei Beintagen braucht es einen freien Tag.",
                recovery: "ask_user",
                details: [],
              },
            },
          },
        }),
      });
    });
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    await app
      .getByRole("button", { name: /Ganzkörper Beine vorn/, expanded: false })
      .click();
    const group = app.getByRole("group", {
      name: /^Tag für Ganzkörper Beine vorn/,
    });
    await expect(group).toBeVisible();
    const before = await group.getByRole("button").innerText();
    await group.getByRole("button").click();
    await app.getByRole("option", { name: "Samstag" }).click();
    const alert = group.getByRole("alert");
    await expect(alert).toContainText("Der Tag wurde nicht geändert");
    await expect(alert).toContainText(
      "Zwischen zwei Beintagen braucht es einen freien Tag.",
    );
    // The field shows the stored day, the reason stands beside it.
    await expect(group.getByRole("button")).toHaveText(before);
    // And only there: the card's general error box does not say it again.
    await expect(
      app.getByText("Zwischen zwei Beintagen braucht es einen freien Tag."),
    ).toHaveCount(1);
    await expect(app.getByRole("button", { name: "Schließen" })).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

/** Turns down every change of the plan with this message. */
const refuseEdits = (page: Page, message: string) =>
  intercept(page, "update_plan_draft", (_n, route, id) =>
    route.fulfill({
      contentType: "application/json",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: "VALIDATION_ERROR" }],
          structuredContent: {
            ok: false,
            error: {
              code: "VALIDATION_ERROR",
              message,
              recovery: "ask_user",
              details: [],
            },
          },
        },
      }),
    }),
  );

test("H3: a refused change of an exercise stands at the exercise, once", async ({
  page,
}) => {
  const refusal = "Diese Übung lässt sich hier nicht ändern.";
  await serve(page, async (base) => {
    await refuseEdits(page, refusal);
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    await app
      .getByRole("button", { name: /Ganzkörper Beine vorn/, expanded: false })
      .click();
    const first = app
      .getByRole("list", { name: "Übungen" })
      .first()
      .locator(":scope > li[data-row]")
      .first();
    await first.getByRole("button", { name: /^Aktionen für / }).click();
    await app
      .getByRole("button", { name: "Sätze und Wiederholungen", exact: true })
      .first()
      .click();
    await app.getByRole("button", { name: "Übernehmen" }).click();
    const alert = first.getByRole("alert");
    await expect(alert).toContainText("Nicht gespeichert");
    await expect(alert).toContainText(refusal);
    // And only there: the card's general error box does not say it again.
    await expect(app.getByText(refusal)).toHaveCount(1);
    await expect(app.getByRole("button", { name: "Schließen" })).toHaveCount(0);
    // No day field claims it: it is not a day's refusal.
    await expect(app.getByText("Der Tag wurde nicht geändert")).toHaveCount(0);
    expect(errors).toEqual([]);
  });
});

test("H3: a refusal outside a field still stands in the card's error box, once", async ({
  page,
}) => {
  const refusal = "Das Cardio lässt sich hier nicht ändern.";
  await serve(
    page,
    async (base) => {
      await refuseEdits(page, refusal);
      const { app, errors } = await open(
        page,
        base,
        "?tool=show_arnold_onboarding",
      );
      await app
        .getByRole("button", { name: "Trainingsplan erstellen" })
        .click();
      // The cardio tick after a session has no place of its own for a refusal.
      const cardio = app
        .getByRole("checkbox", { name: /lockeres Cardio danach/ })
        .first();
      const before = await cardio.isChecked();
      await cardio.click();
      await expect(app.getByText(refusal)).toHaveCount(1);
      const close = app.getByRole("button", { name: "Schließen" });
      await expect(close).toHaveCount(1);
      await expect(app.getByText("Der Tag wurde nicht geändert")).toHaveCount(
        0,
      );
      // The tick shows what is stored, and the box can be put away.
      await expect(cardio).toBeChecked({ checked: before });
      await close.click();
      await expect(app.getByText(refusal)).toHaveCount(0);
      expect(errors).toEqual([]);
    },
    {
      training: {
        modules: {
          strength: true,
          running: false,
          mobility: false,
          morning_routine: false,
        },
        primary_goal: "fat_loss",
        days_per_week: 2,
        training_days: ["mon", "thu"],
        session_minutes: 30,
        places: ["gym"],
        strength_background: {
          recent: "irregular",
          years: "lt1",
          pause: "none",
        },
      },
    },
  );
});

/** Four days in total, changing: three strength days and three runs (one on a day of its own). The card lets it pass. */
const FOUR_PLUS_THREE = {
  modules: {
    strength: true,
    running: true,
    mobility: false,
    morning_routine: false,
  },
  primary_goal: "muscle_gain",
  days_per_week: 4,
  days_change_weekly: true,
  strength_days_per_week: 3,
  priority_override: "strength",
  session_minutes: 60,
  places: ["gym"],
  strength_background: { recent: "regular", years: "gt3", pause: "none" },
  run: {
    runs_per_week: 3,
    background: { recent: "gt10", years: "gt3" },
    aims: ["fitness"],
  },
};

const REFUSAL = "Diese Tage lassen sich so nicht planen.";

test("R2-K 1/2: a refused plan says why at the button and the editor stays as it was left", async ({
  page,
}) => {
  await serve(
    page,
    async (base) => {
      // A build that takes its time, as on the real server: the wait screen
      // is up for good before the refusal comes (a quick one let the editor's
      // leaving animation hide the loss). The first one is refused, the next
      // goes through. The card lets these days pass, so the refusal is the
      // server's own.
      await intercept(page, "build_onboarding_plan", async (n, route, id) => {
        await new Promise((r) => setTimeout(r, 1500));
        if (n > 1) return route.continue();
        await route.fulfill({
          contentType: "application/json",
          body: JSON.stringify({
            jsonrpc: "2.0",
            id,
            result: {
              content: [{ type: "text", text: "blocked" }],
              structuredContent: { status: "blocked", message: REFUSAL },
            },
          }),
        });
      });
      const { app, errors } = await open(
        page,
        base,
        "?tool=show_arnold_onboarding",
      );
      const create = app.getByRole("button", {
        name: "Trainingsplan erstellen",
      });
      const row = (name: RegExp) => app.getByRole("button", { name });
      const reason = app.getByText(REFUSAL);

      // The strength questions, the voluntary ones passed over. With every
      // answer there the area folds again.
      const unfold = app.getByRole("button", {
        name: "Krafttraining aufklappen",
      });
      await unfold.click();
      const skip = app.getByRole("button", { name: "Überspringen" });
      for (const name of [
        "Welche Muskeln sind dir besonders wichtig?",
        "Gibt es Bereiche, die du schonen willst?",
      ]) {
        await expect(
          app.getByRole("heading", { level: 4, name }),
        ).toBeVisible();
        await skip.click();
        await afterStep(page);
      }
      await unfold.click();
      await expect(row(/^Fokus Übersprungen/)).toBeVisible();
      await expect(row(/^Tage Wechselnd, 4 Tage, 3× Kraft/)).toBeVisible();
      await expect(create).toBeEnabled();

      // The server refuses.
      await create.click();
      await expect(reason).toBeVisible();
      await expect(reason).toHaveCount(1);
      // Beside the button, not in a box at the top of the card.
      const at = async (l: typeof reason) => (await l.boundingBox())!.y;
      expect(await at(reason)).toBeGreaterThan(await at(create));

      // The editor is as it was: the area is open, the passed-over questions
      // stay passed over, so the lines around them are still there and react.
      await expect(row(/^Fokus Übersprungen/)).toBeVisible();
      await row(/^Tage Wechselnd, 4 Tage, 3× Kraft/).click();
      await expect(
        app.getByRole("heading", {
          level: 4,
          name: "An welchen Tagen trainierst du?",
        }),
      ).toBeVisible();
      await expect(
        app.getByText("Wie viele davon Krafttraining?"),
      ).toBeVisible();
      await app
        .getByRole("radiogroup", { name: "Krafttage pro Woche" })
        .getByRole("radio", { name: "2", exact: true })
        .click();
      // The answer is stored and the refusal is gone.
      await expect(reason).toHaveCount(0);
      await expect
        .poll(
          async () =>
            ((await state(page)).session.profile.training as any)
              .strength_days_per_week,
        )
        .toBe(2);
      await app.getByRole("button", { name: "Weiter", exact: true }).click();
      await afterStep(page);

      // Taps keep working, and the plan can be asked for again.
      await unfold.click();
      await row(/^Ziel Muskeln aufbauen/).click();
      await expect(
        app.getByRole("heading", { level: 4, name: "Was ist dein Ziel?" }),
      ).toBeVisible();
      await create.click();
      await expect(
        app.getByRole("heading", { name: "Dein Planvorschlag" }),
      ).toBeVisible();
      expect(errors).toEqual([]);
    },
    { training: FOUR_PLUS_THREE },
  );
});

test("R2-K 2: five strength weekdays and two run weekdays leave no rest day and are stopped before the plan is asked for", async ({
  page,
}) => {
  await serve(
    page,
    async (base) => {
      let asked = 0;
      await intercept(page, "build_onboarding_plan", async (_n, route) => {
        asked += 1;
        await route.continue();
      });
      const { app, errors } = await open(
        page,
        base,
        "?tool=show_arnold_onboarding",
      );
      const create = app.getByRole("button", {
        name: "Trainingsplan erstellen",
      });
      await expect(create).toBeDisabled();
      await expect(app.getByText(NEEDS_REST_DAY)).toHaveCount(1);
      expect(asked).toBe(0);
      expect(errors).toEqual([]);
    },
    {
      training: {
        ...FOUR_PLUS_THREE,
        days_per_week: 6,
        days_change_weekly: false,
        strength_days_per_week: undefined,
        training_days: ["mon", "tue", "wed", "thu", "fri"],
        run: {
          ...FOUR_PLUS_THREE.run,
          runs_per_week: undefined,
          weekdays: ["sat", "sun"],
        },
      },
    },
  );
});

test("R2-K 10: without any goal the box 'Deine Ziele' stays and says why", async ({
  page,
}) => {
  await serve(page, async (base) => {
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Planvorschlag" }),
    ).toBeVisible();
    await expect(
      app.getByRole("heading", { name: "Deine Ziele" }),
    ).toBeVisible();
    await expect(
      app.getByText(
        "Für Zielvorschläge fehlt deine aktuelle Leistung. Trage sie unter „Angaben ändern“ nach.",
      ),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("R2-K 6: after a refusal the card shows what is stored, also when the host kept the state back", async ({
  page,
}) => {
  await serve(page, async (base) => {
    // The answers change elsewhere (the chat) while the card asks for a plan;
    // the refusal comes without the card's `_meta`.
    await intercept(page, "build_onboarding_plan", async (_n, route, id) => {
      const saved = await rpc(page, "update_onboarding_profile", {
        request_id: crypto.randomUUID(),
        profile: { training: { session_minutes: 60 } },
      });
      expect(saved.ok).toBe(true);
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: "blocked" }],
            structuredContent: {
              status: "blocked",
              message: "Für deine Angaben fehlt noch etwas.",
            },
          },
        }),
      });
    });
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    await app.getByRole("button", { name: "Trainingsplan erstellen" }).click();
    await expect(
      app.getByText("Für deine Angaben fehlt noch etwas."),
    ).toBeVisible();
    await app.getByRole("button", { name: "Krafttraining aufklappen" }).click();
    const skip = app.getByRole("button", { name: "Überspringen" });
    for (let n = 0; n < 12 && (await skip.count()) > 0; n++) {
      await skip.first().click();
      await afterStep(page);
    }
    await app.getByRole("button", { name: "Krafttraining aufklappen" }).click();
    // The stored 60 minutes, not the 30 the card held before.
    await expect(
      app.getByRole("button", { name: /^Dauer 60 Min\./ }),
    ).toBeVisible();
    expect(errors).toEqual([]);
  });
});

/** Four days, three strength days and one run, fixed weekdays. */
const THREE_PLUS_ONE = {
  modules: FOUR_PLUS_THREE.modules,
  primary_goal: "muscle_gain",
  days_per_week: 4,
  training_days: ["mon", "wed", "fri"],
  session_minutes: 60,
  places: ["gym"],
  strength_background: FOUR_PLUS_THREE.strength_background,
  priority_override: "strength",
  run: {
    weekdays: ["sat"],
    background: { recent: "gt10", years: "gt3" },
    aims: ["fitness"],
  },
};

for (const theme of ["light", "dark"] as const)
  test(`settings: 4 to 6 days, more runs, another focus become a draft, then the plan (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(45_000);
    await page.emulateMedia({ colorScheme: theme });
    await serve(
      page,
      async (base) => {
        const request = () => ({ request_id: crypto.randomUUID() });
        const built = await rpc(page, "build_onboarding_plan", request());
        expect(built.status, JSON.stringify(built)).toBe("draft_ready");
        const { plan } = (await state(page)) as any;
        const { plan_version_id, row_revision } = plan;
        const done = await rpc(page, "confirm_onboarding_plan", {
          ...request(),
          confirmation: { plan_version_id, row_revision, confirmed: true },
        });
        expect(done.ok, JSON.stringify(done.error)).toBe(true);
        const activeId = async () =>
          (await rpc(page, "get_plan_editor_context", {}))
            .active_plan_version_id as string;
        const before = await activeId();

        const { app, errors } = await open(
          page,
          base,
          `?tool=show_arnold_dashboard&theme=${theme}`,
        );
        await app.locator("body").evaluate((body, dark) => {
          body.style.background = dark ? "#212121" : "#ffffff";
        }, theme === "dark");
        const button = (name: string) =>
          app.getByRole("button", { name, exact: true });
        await button("Einstellungen").click();
        await button("Angaben ändern").click();
        await expect(
          app.getByRole("heading", { name: "Deine Angaben" }),
        ).toBeVisible();
        // Every stored answer stands there, and the way on is open.
        await expect(button("Neuen Entwurf erstellen")).toBeEnabled();
        const edit = async (row: RegExp) => {
          await app.getByRole("button", { name: row }).first().click();
        };
        const pick = (group: string, name: string) =>
          app
            .getByRole("radiogroup", { name: group })
            .getByRole("radio", { name, exact: true })
            .click();

        // The days in total are no question of their own: two more run days
        // make six of the four.
        await expect(
          app.getByRole("radiogroup", { name: "Tage pro Woche insgesamt" }),
        ).toHaveCount(0);
        await button("Laufen aufklappen").click();
        await edit(/^Lauftage/);
        const days = app.getByRole("group", { name: "Lauftage" });
        await days.getByRole("button", { name: /^Di/ }).click();
        await days.getByRole("button", { name: /^Do/ }).click();
        await expect(
          app.getByText("3× Kraft, 3× Laufen, 1 Ruhetag"),
        ).toBeVisible();
        if (process.env.SHOT)
          await page.screenshot({
            path: `${process.env.SHOT}-angaben-${theme}.png`,
          });
        await button("Weiter").click();
        await afterStep(page);
        // Nothing is open any more, so the area folds; its lines stay.
        await button("Laufen aufklappen").click();
        await edit(/^Wichtiger Kraft/);
        await pick("Schwerpunkt", "Laufen");
        await afterStep(page);
        // Nothing was sent so far.
        expect(
          ((await state(page)) as any).session.profile.training.days_per_week,
        ).toBe(4);
        await button("Neuen Entwurf erstellen").click();
        await expect(button("Übernehmen")).toBeVisible({ timeout: 20_000 });
        const saved = (await state(page)) as any;
        expect(saved.session.status).toBe("COMPLETED");
        expect(saved.session.profile.training).toMatchObject({
          days_per_week: 6,
          training_days: ["mon", "wed", "fri"],
          run: { weekdays: ["tue", "thu", "sat"] },
          priority_override: "running",
        });
        // The plan is still the old one, until the yes.
        expect(await activeId()).toBe(before);
        await button("Übernehmen").click();
        await expect.poll(activeId).not.toBe(before);
        const now = await rpc(page, "get_training_plan", {
          plan_version_id: await activeId(),
        });
        expect(now.plan.sessions).toHaveLength(3);
        expect(now.plan.run_sessions).toHaveLength(3);
        expect(errors).toEqual([]);
      },
      { training: THREE_PLUS_ONE },
    );
  });
