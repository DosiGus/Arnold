import AxeBuilder from "@axe-core/playwright";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";
import { NEEDS_REST_DAY_DE } from "../../src/shared/weekdays";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * The days of the week in the setup card (Kevin, 09.12.2026): the days in
 * total under "Über dich", then per area the weekdays (or "Meine Tage
 * wechseln" with a count), "x von y Tagen vergeben" under the questions and
 * the lock of the plan button when the days do not fit. 375 px, light and
 * dark; a server of its own per test (invented data, planner v2).
 */
test.use({ viewport: { width: 375, height: 812 } });

/** Strength and running chosen and answered, except for every day question. */
const WITHOUT_DAYS = {
  modules: {
    strength: true,
    running: true,
    mobility: false,
    morning_routine: false,
  },
  primary_goal: "muscle_gain",
  session_minutes: 60,
  places: ["gym"],
  strength_background: { recent: "regular", years: "gt3", pause: "none" },
  run: {
    background: { recent: "gt10", years: "gt3" },
    aims: ["fitness"],
  },
};

async function serve(
  page: Page,
  training: Record<string, unknown>,
  run: (base: string) => Promise<void>,
) {
  const server = createHttpApp({
    allowedHosts: ["127.0.0.1"],
    allowedOrigins: [],
    workoutRuntime: createFixtureOnboarding({
      dataset: newTrackerDataset("trk_setup_days"),
    }),
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((ready) => server.once("listening", ready));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await page.goto(`${base}/health`);
    await callTool(page, "start_arnold_onboarding", {
      request_id: crypto.randomUUID(),
    });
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
        training,
      },
    });
    expect(saved?.ok, JSON.stringify(saved?.error)).toBe(true);
    await run(base);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

async function axe(page: Page, app: FrameLocator, name: string) {
  // Let transitions end before colours are measured.
  await page.waitForTimeout(600);
  const result = await new AxeBuilder({ page })
    .include(["iframe", "body"])
    .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
    .analyze();
  expect(
    result.violations.flatMap((v) =>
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

const TOTAL = "Tage pro Woche insgesamt";

for (const theme of ["light", "dark"] as const)
  test(`days in total, then strength Mo+Do and running Di+Fr (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme });
    await serve(page, WITHOUT_DAYS, async (base) => {
      const { app, errors } = await open(
        page,
        base,
        `?tool=show_arnold_onboarding&theme=${theme}`,
      );
      await app.locator("body").evaluate((body, dark) => {
        body.style.background = dark ? "#212121" : "#ffffff";
      }, theme === "dark");
      const button = (name: string) =>
        app.getByRole("button", { name, exact: true });
      const create = button("Trainingsplan erstellen");
      const budget = (text: string) =>
        expect(app.getByText(text, { exact: true })).toBeVisible();
      const skipRest = async () => {
        const skip = button("Überspringen").first();
        // The next question arrives a beat after the last one left, and the
        // button can go while it is clicked: look twice, click patiently.
        for (let n = 0; n < 12; n++) {
          const there = () => skip.isVisible().catch(() => false);
          if (!(await there())) {
            await page.waitForTimeout(500);
            if (!(await there())) break;
          }
          await skip.click({ timeout: 3_000 }).catch(() => undefined);
        }
      };

      // The question stands directly below "Über dich", with its help text.
      const after = await app
        .getByRole("heading", { level: 3, name: "Über dich" })
        .evaluate(
          (h) =>
            h.closest("section")?.nextElementSibling?.querySelector("h3")
              ?.textContent,
        );
      expect(after).toBe(
        "An wie vielen Tagen pro Woche willst du insgesamt trainieren?",
      );
      await expect(
        app.getByText("Du entscheidest, dein Plan hält sich genau daran.", {
          exact: false,
        }),
      ).toBeVisible();
      const total = app.getByRole("radiogroup", { name: TOTAL });
      await expect(total.getByRole("radio")).toHaveText([
        "1",
        "2",
        "3",
        "4",
        "5",
        "6",
      ]);
      // Without an answer nothing can be built, and the card says what is open.
      await expect(create).toBeDisabled();
      await expect(
        app.getByText(/Es fehlt noch: .*Tage pro Woche insgesamt/),
      ).toBeVisible();
      await total.getByRole("radio", { name: "4", exact: true }).click();
      await expect(app.getByRole("img", { name: "beantwortet" })).toBeVisible();

      // Strength: weekdays, or "Meine Tage wechseln"; the count follows.
      await button("Krafttraining aufklappen").click();
      await skipRest();
      await expect(
        app.getByRole("heading", { level: 4, name: "An welchen Tagen?" }),
      ).toBeVisible();
      await expect(button("Meine Tage wechseln")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await button("Mo").click();
      await button("Do").click();
      await budget("2 von 4 Tagen vergeben");
      await button("Weiter").click();
      await skipRest();

      // Running: the same days; a run on a strength day would take none.
      // The next area opens by itself once strength is done.
      await skipRest();
      await expect(
        app.getByRole("heading", {
          level: 4,
          name: "An welchen Tagen möchtest du laufen?",
        }),
      ).toBeVisible();
      await expect(
        app.getByText(
          "Ein Lauf an einem Krafttag kommt nach dem Krafttraining.",
          { exact: false },
        ),
      ).toBeVisible();
      await button("Di").click();
      await button("Fr").click();
      await budget("2× Kraft, 2× Laufen, 3 Ruhetage");
      await budget(
        "Mobility und Morgenroutine kommen dazu und zählen nicht als Trainingstag.",
      );
      if (process.env.SHOT)
        await page.screenshot({ path: `${process.env.SHOT}-${theme}.png` });
      await axe(page, app, `tage-vergeben-${theme}`);
      // What comes first is the last open answer.
      await expect(create).toBeDisabled();
      await button("Weiter").click();
      await app
        .getByRole("radiogroup", { name: "Schwerpunkt" })
        .getByRole("radio", { name: "Laufen", exact: true })
        .click();
      await expect(create).toBeEnabled();
      await expect(app.getByText(NEEDS_REST_DAY_DE)).toHaveCount(0);

      // The same days reach Arnold as weekdays; the card sends no placement.
      const stored = (await callTool(page, "get_onboarding_state", {})).session
        .profile.training;
      expect(stored).toMatchObject({
        days_per_week: 4,
        training_days: ["mon", "thu"],
        run: { weekdays: ["tue", "fri"] },
        priority_override: "running",
      });
      expect(stored.run_placement).toBeUndefined();
      expect(errors).toEqual([]);
    });
  });

for (const theme of ["light", "dark"] as const)
  test(`four strength days and two other run days do not fit four (${theme})`, async ({
    page,
  }) => {
    test.setTimeout(90_000);
    await page.emulateMedia({ colorScheme: theme });
    await serve(
      page,
      {
        ...WITHOUT_DAYS,
        priority_override: "balanced",
        days_per_week: 4,
        training_days: ["mon", "tue", "wed", "thu"],
        run: { ...WITHOUT_DAYS.run, weekdays: ["fri", "sat"] },
      },
      async (base) => {
        const { app, errors } = await open(
          page,
          base,
          `?tool=show_arnold_onboarding&theme=${theme}`,
        );
        await app.locator("body").evaluate((body, dark) => {
          body.style.background = dark ? "#212121" : "#ffffff";
        }, theme === "dark");
        const button = (name: string) =>
          app.getByRole("button", { name, exact: true });
        const create = button("Trainingsplan erstellen");
        const reason = app.getByText(/6 Trainingstage gewählt, aber 4 Tage/);

        // Locked, with the reason right below the button.
        await expect(create).toBeDisabled();
        await expect(reason).toHaveCount(1);
        const at = async (l: typeof reason | typeof create) =>
          (await l.boundingBox())!.y;
        expect(await at(reason)).toBeGreaterThan(await at(create));

        // The count says so under the question, with the same words.
        await button("Laufen aufklappen").click();
        await app.getByRole("button", { name: /^Lauftage/ }).click();
        await expect(app.getByText("6 von 4 Tagen vergeben")).toBeVisible();
        await expect(reason).toHaveCount(2);
        await axe(page, app, `tage-zu-viele-${theme}`);

        // More days in total make it fit; the lock and the reason go.
        await app
          .getByRole("radiogroup", { name: TOTAL })
          .getByRole("radio", { name: "6", exact: true })
          .click();
        await expect(
          app.getByText("4× Kraft, 2× Laufen, 1 Ruhetag"),
        ).toBeVisible();
        await expect(reason).toHaveCount(0);
        await expect(create).toBeEnabled();
        expect(errors).toEqual([]);
      },
    );
  });

/** The tester's "clicks need a second click": slow answers, ordinary taps. */
test("a tap holds while Arnold answers late, and nothing ticks itself", async ({
  page,
}) => {
  await serve(page, {}, async (base) => {
    let answered = 0;
    await page.route("**/mcp", async (route) => {
      const body = route.request().postDataJSON() as {
        params?: { name?: string };
      } | null;
      if (body?.params?.name !== "update_onboarding_profile")
        return route.continue();
      // Arnold has stored it; the answer takes its time.
      const response = await route.fetch();
      await new Promise((resolve) => setTimeout(resolve, 900));
      await route.fulfill({ response });
      answered++;
    });
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    const area = (name: string) =>
      app.getByRole("checkbox", { name, exact: true });
    const five = app
      .getByRole("radiogroup", { name: TOTAL })
      .getByRole("radio", { name: "5", exact: true });

    // The days in total are stored before any area is chosen: none is ticked.
    await five.click();
    await expect.poll(() => answered).toBe(1);
    await page.waitForTimeout(200);
    await expect(area("Krafttraining")).not.toBeChecked();

    // So the first tap on strength ticks it, and the second area is tapped
    // while that save is still under way.
    await area("Krafttraining").click();
    await expect(area("Krafttraining")).toBeChecked();
    await page.waitForTimeout(600);
    await area("Laufen").click();
    await expect(area("Laufen")).toBeChecked();
    await expect.poll(() => answered).toBe(2);
    await expect(area("Laufen")).toBeChecked();
    await expect.poll(() => answered).toBe(3);
    await page.waitForTimeout(200);
    for (const name of ["Krafttraining", "Laufen"])
      await expect(area(name)).toBeChecked();
    await expect(five).toHaveAttribute("aria-checked", "true");
    const stored = (await callTool(page, "get_onboarding_state", {})).session
      .profile.training;
    expect(stored).toMatchObject({
      days_per_week: 5,
      modules: { strength: true, running: true },
    });
    expect(errors).toEqual([]);
  });
});

test("seven days in a week leave no rest day: the plan is not asked for", async ({
  page,
}) => {
  await serve(
    page,
    {
      ...WITHOUT_DAYS,
      days_per_week: 6,
      training_days: ["mon", "tue", "wed", "thu", "fri"],
      run: { ...WITHOUT_DAYS.run, weekdays: ["sat", "sun"] },
    },
    async (base) => {
      const { app, errors } = await open(
        page,
        base,
        "?tool=show_arnold_onboarding",
      );
      await expect(
        app.getByRole("button", { name: "Trainingsplan erstellen" }),
      ).toBeDisabled();
      await expect(app.getByText(NEEDS_REST_DAY_DE)).toHaveCount(1);
      expect(errors).toEqual([]);
    },
  );
});

test("changing weekdays: a count of strength days and of runs, no weekdays", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const training = { ...WITHOUT_DAYS, priority_override: "strength" };
  await serve(page, training, async (base) => {
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    const button = (name: string) =>
      app.getByRole("button", { name, exact: true });
    const create = button("Trainingsplan erstellen");
    const radio = (group: string, name: string) =>
      app
        .getByRole("radiogroup", { name: group })
        .getByRole("radio", { name, exact: true })
        .click();
    const skipRest = async () => {
      const skip = button("Überspringen").first();
      // The next question arrives a beat after the last one left, and the
      // button can go while it is clicked: look twice, click patiently.
      for (let n = 0; n < 12; n++) {
        const there = () => skip.isVisible().catch(() => false);
        if (!(await there())) {
          await page.waitForTimeout(500);
          if (!(await there())) break;
        }
        await skip.click({ timeout: 3_000 }).catch(() => undefined);
      }
    };
    await radio(TOTAL, "4");

    // Strength: "Meine Tage wechseln", then how many of the days are strength.
    await button("Krafttraining aufklappen").click();
    await skipRest();
    await button("Meine Tage wechseln").click();
    await expect(button("Meine Tage wechseln")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await button("Weiter").click();
    await expect(
      app.getByRole("heading", {
        level: 4,
        name: "Wie viele davon Krafttraining?",
      }),
    ).toBeVisible();
    // No more than the days in total.
    await expect(
      app
        .getByRole("radiogroup", { name: "Krafttage pro Woche" })
        .getByRole("radio"),
    ).toHaveText(["1", "2", "3", "4"]);
    await radio("Krafttage pro Woche", "3");
    // The count moves on with "Weiter", so the tally stays in view first.
    await expect(app.getByText("3 von 4 Tagen vergeben")).toBeVisible();
    await button("Weiter").click();
    await skipRest();

    // Running: with changing days a count of runs instead of weekdays.
    // The next area opens by itself once strength is done.
    await skipRest();
    await expect(
      app.getByRole("heading", { level: 4, name: "Wie viele Läufe?" }),
    ).toBeVisible();
    await expect(button("Mo")).toHaveCount(0);
    await radio("Läufe pro Woche", "2");
    // One run takes the free day, the other comes after a strength session.
    await expect(
      app.getByText(
        "3× Kraft, 2× Laufen (davon 1 nach dem Krafttraining), 3 Ruhetage",
      ),
    ).toBeVisible();
    await expect(create).toBeEnabled();

    const stored = (await callTool(page, "get_onboarding_state", {})).session
      .profile.training;
    expect(stored).toMatchObject({
      days_per_week: 4,
      days_change_weekly: true,
      strength_days_per_week: 3,
      run: { runs_per_week: 2 },
    });
    expect(stored.run_placement).toBeUndefined();

    // More runs than strength sessions and free days can hold are refused.
    await radio("Läufe pro Woche", "6");
    await expect(
      app.getByText(/Für 6 Läufe reichen deine 4 Tage nicht/),
    ).toHaveCount(2);
    await expect(create).toBeDisabled();
    expect(errors).toEqual([]);
  });
});

test("the whole area row answers a tap, not only the box and the arrow", async ({
  page,
}) => {
  await serve(page, {}, async (base) => {
    const { app, errors } = await open(
      page,
      base,
      "?tool=show_arnold_onboarding",
    );
    const box = app.getByRole("checkbox", {
      name: "Krafttraining",
      exact: true,
    });
    const row = app.locator('[data-area-row="Krafttraining"]');
    await expect(box).not.toBeChecked();
    // The gap right of the label, left of the row's end.
    const gap = async () => {
      const b = (await row.boundingBox())!;
      return { x: b.width * 0.62, y: b.height / 2 };
    };
    await row.click({ position: await gap() });
    await expect(box).toBeChecked();
    const fold = app.getByRole("button", { name: "Krafttraining zuklappen" });
    const unfold = app.getByRole("button", {
      name: "Krafttraining aufklappen",
    });
    await expect(fold).toBeVisible();
    await row.click({ position: await gap() });
    await expect(unfold).toBeVisible();
    await row.click({ position: await gap() });
    await expect(fold).toBeVisible();
    await expect(box).toBeChecked();
    expect(errors).toEqual([]);
  });
});
