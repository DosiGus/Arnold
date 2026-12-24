import AxeBuilder from "@axe-core/playwright";
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { newTrackerDataset } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";
import { NEEDS_REST_DAY_DE } from "../../src/shared/weekdays";
import { afterStep, callTool } from "./helpers";
import { open } from "./host";

/**
 * The days of the week in the setup card (shortened 23.12.2026): no question
 * for the days in total any more. Per area the weekdays, and the total
 * follows from them; with "Meine Tage wechseln" the total and the counts are
 * asked in the day question. "x von y Tagen vergeben" or the week in one
 * line under the questions, and the lock of the plan button when the days do
 * not fit. 375 px, light and dark; a server of its own per test (invented
 * data, planner v2).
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
  test(`the days in total follow from strength Mo+Do and running Di+Fr (${theme})`, async ({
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
      const question = (name: string) =>
        app.getByRole("heading", { level: 4, name, exact: true });
      const skip = async (name: string) => {
        await expect(question(name)).toBeVisible();
        await button("Überspringen").click();
        await afterStep(page);
        await expect(question(name)).toHaveCount(0);
      };

      // The days in total are no question of their own any more.
      await expect(app.getByRole("radiogroup", { name: TOTAL })).toHaveCount(0);
      // Without the days nothing can be built, and the card says what is open.
      await expect(create).toBeDisabled();
      await expect(
        app.getByText(/Es fehlt noch: .*Krafttage, Lauftage/),
      ).toBeVisible();

      // Strength: weekdays, or "Meine Tage wechseln".
      await button("Krafttraining aufklappen").click();
      await skip("Welche Muskeln sind dir besonders wichtig?");
      await expect(question("An welchen Tagen trainierst du?")).toBeVisible();
      await expect(button("Meine Tage wechseln")).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      await button("Mo").click();
      await button("Do").click();
      // Nothing is counted while the running days are still open.
      await expect(app.getByText(/Tagen vergeben/)).toHaveCount(0);
      await button("Weiter").click();
      await afterStep(page);
      await skip("Gibt es Bereiche, die du schonen willst?");

      // Running: the next area opens by itself once strength is done. A run
      // on a strength day would take no day of its own.
      await expect(question("An welchen Tagen läufst du?")).toBeVisible();
      await expect(
        app.getByText("An einem Krafttag läufst du nach dem Krafttraining."),
      ).toBeVisible();
      await button("Di").click();
      await button("Fr").click();
      await budget("2× Kraft, 2× Laufen, 3 Ruhetage");
      if (process.env.SHOT)
        await page.screenshot({ path: `${process.env.SHOT}-${theme}.png` });
      await axe(page, app, `tage-vergeben-${theme}`);
      // What comes first is the last open answer.
      await expect(create).toBeDisabled();
      await button("Weiter").click();
      await afterStep(page);
      await expect(question("Was ist dir wichtiger?")).toBeVisible();
      await app
        .getByRole("radiogroup", { name: "Schwerpunkt" })
        .getByRole("radio", { name: "Laufen", exact: true })
        .click();
      await expect(create).toBeEnabled();
      await expect(app.getByText(NEEDS_REST_DAY_DE)).toHaveCount(0);

      // The weekdays reach Arnold, and the days in total follow from them;
      // the card sends no placement.
      await expect
        .poll(
          async () =>
            (await callTool(page, "get_onboarding_state", {})).session.profile
              .training.priority_override,
        )
        .toBe("running");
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

        // The count says so under the question, with the same words. The
        // question that does not fit is the open one, and "Weiter" is off.
        await button("Laufen aufklappen").click();
        await expect(
          app.getByRole("heading", {
            level: 4,
            name: "An welchen Tagen läufst du?",
          }),
        ).toBeVisible();
        await expect(app.getByText("6 von 4 Tagen vergeben")).toBeVisible();
        await expect(reason).toHaveCount(2);
        await expect(button("Weiter")).toBeDisabled();
        await axe(page, app, `tage-zu-viele-${theme}`);

        // The days in total follow the weekdays at the next tap: one run day
        // less, and the week fits; the lock and the reason go.
        await button("Sa").click();
        await expect(
          app.getByText("4× Kraft, 1× Laufen, 2 Ruhetage"),
        ).toBeVisible();
        await expect(reason).toHaveCount(0);
        await expect(button("Weiter")).toBeEnabled();
        await expect(create).toBeEnabled();
        await expect
          .poll(
            async () =>
              (await callTool(page, "get_onboarding_state", {})).session.profile
                .training.days_per_week,
          )
          .toBe(5);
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

    // Nothing is ticked before the user taps (the days in total, once the
    // first stored tap here, are no question of their own any more).
    for (const name of ["Krafttraining", "Laufen", "Mobility", "Morgenroutine"])
      await expect(area(name)).not.toBeChecked();

    // The first tap on strength ticks it, and the second area is tapped
    // while that save is still under way.
    await area("Krafttraining").click();
    await expect(area("Krafttraining")).toBeChecked();
    await page.waitForTimeout(600);
    expect(answered).toBe(0);
    await area("Laufen").click();
    await expect(area("Laufen")).toBeChecked();
    await expect.poll(() => answered).toBe(1);
    await expect(area("Laufen")).toBeChecked();
    await expect.poll(() => answered).toBe(2);
    await page.waitForTimeout(200);
    for (const name of ["Krafttraining", "Laufen"])
      await expect(area(name)).toBeChecked();
    for (const name of ["Mobility", "Morgenroutine"])
      await expect(area(name)).not.toBeChecked();
    const stored = (await callTool(page, "get_onboarding_state", {})).session
      .profile.training;
    expect(stored).toMatchObject({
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
    const question = (name: string) =>
      app.getByRole("heading", { level: 4, name, exact: true });
    const skip = async (name: string) => {
      await expect(question(name)).toBeVisible();
      await button("Überspringen").click();
      await afterStep(page);
      await expect(question(name)).toHaveCount(0);
    };

    // Strength: "Meine Tage wechseln", then the days in total and how many
    // of them are strength, all in the day question.
    await button("Krafttraining aufklappen").click();
    await skip("Welche Muskeln sind dir besonders wichtig?");
    await expect(question("An welchen Tagen trainierst du?")).toBeVisible();
    await expect(app.getByRole("radiogroup", { name: TOTAL })).toHaveCount(0);
    await button("Meine Tage wechseln").click();
    await expect(button("Meine Tage wechseln")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await expect(
      app.getByText("Wie viele Tage pro Woche insgesamt?"),
    ).toBeVisible();
    await expect(
      app.getByRole("radiogroup", { name: TOTAL }).getByRole("radio"),
    ).toHaveText(["1", "2", "3", "4", "5", "6"]);
    await radio(TOTAL, "4");
    await expect(app.getByText("Wie viele davon Krafttraining?")).toBeVisible();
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
    await afterStep(page);
    await skip("Gibt es Bereiche, die du schonen willst?");

    // Running: with changing days a count of runs instead of weekdays.
    // The next area opens by itself once strength is done.
    await expect(question("Wie oft läufst du pro Woche?")).toBeVisible();
    await expect(button("Mo")).toHaveCount(0);
    // A run needs a day of the total or a strength day to follow: never more
    // runs than days are offered.
    await expect(
      app
        .getByRole("radiogroup", { name: "Läufe pro Woche" })
        .getByRole("radio"),
    ).toHaveText(["1", "2", "3", "4"]);
    await radio("Läufe pro Woche", "2");
    // One run takes the free day, the other comes after a strength session.
    await expect(
      app.getByText(
        "3× Kraft, 2× Laufen (davon 1 nach dem Krafttraining), 3 Ruhetage",
      ),
    ).toBeVisible();
    await expect(create).toBeEnabled();

    await expect
      .poll(
        async () =>
          (await callTool(page, "get_onboarding_state", {})).session.profile
            .training.run?.runs_per_week,
      )
      .toBe(2);
    const stored = (await callTool(page, "get_onboarding_state", {})).session
      .profile.training;
    expect(stored).toMatchObject({
      days_per_week: 4,
      days_change_weekly: true,
      strength_days_per_week: 3,
      run: { runs_per_week: 2 },
    });
    expect(stored.run_placement).toBeUndefined();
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
