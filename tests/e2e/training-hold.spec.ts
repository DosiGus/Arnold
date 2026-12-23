import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { AddressInfo } from "node:net";
import { createHttpApp } from "../../src/server/http";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { planFixtureDataset } from "../../src/server/plan/fixture";
import { callTool } from "./helpers";
import { open } from "./host";

/**
 * W5-06: the training card with a hold exercise (seconds), the voluntary
 * "Satz starten", the optional session question and an own cardio unit.
 * A server of its own with the `hold_cardio` plan (new planning way), so no
 * other spec shares its writes. Invented data only.
 */
test.use({ viewport: { width: 375, height: 900 } });

async function withServer<T>(run: (base: string) => Promise<T>): Promise<T> {
  const server = createHttpApp({
    allowedHosts: ["127.0.0.1"],
    allowedOrigins: [],
    workoutRuntime: createFixtureOnboarding({
      dataset: planFixtureDataset("hold_cardio"),
    }),
  }).listen(0, "127.0.0.1");
  try {
    await new Promise((ready) => server.once("listening", ready));
    return await run(
      `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    );
  } finally {
    server.close();
  }
}

type SavedSet = {
  duration_s?: number;
  reps: number;
  started_at_utc: string | null;
  ended_at_utc: string | null;
};
type Saved = {
  workout_id: string;
  activity_type?: string;
  session_rpe?: number;
  status: string;
  sets: SavedSet[];
};

/** Every stored training with its sets, read through the tools. */
async function saved(page: Page, cardio = false): Promise<Saved[]> {
  const list = (await callTool(page, "get_arnold_workouts", {})) as {
    workouts: { workout_id: string }[];
  };
  const all = await Promise.all(
    list.workouts.map(async ({ workout_id }) => {
      const c = (await callTool(page, "get_next_workout", { workout_id })) as {
        workout: Omit<Saved, "sets">;
        sets: SavedSet[];
      };
      return { ...c.workout, sets: c.sets };
    }),
  );
  return all.filter((w) => (w.activity_type === "cardio") === cardio);
}

for (const theme of ["light", "dark"] as const) {
  test(`hold exercise, set start and session question at 375 px (${theme})`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    await withServer(async (base) => {
      const { app, errors } = await open(
        page,
        base,
        `?card=today&theme=${theme}`,
      );
      await expect(app.getByRole("heading", { name: "Rumpf" })).toBeVisible();
      // Hold exercise: seconds instead of weight and repetitions.
      await expect(app.getByText("3 × 45 s halten")).toBeVisible();
      const seconds = app.getByRole("textbox", {
        name: "Demo Plank Satz 1 Sekunden",
      });
      await expect(seconds).toHaveValue("45");
      await expect(
        app.getByRole("textbox", {
          name: /Demo Plank Satz 1 (Gewicht|Wiederholungen)/,
        }),
      ).toHaveCount(0);
      // The ordinary exercise keeps weight and repetitions.
      await expect(
        app.getByRole("textbox", {
          name: "Demo Seitheben Satz 1 Wiederholungen",
        }),
      ).toBeVisible();
      // No session question before a set is done.
      await expect(
        app.getByText("Wie anstrengend war die Einheit?"),
      ).toHaveCount(0);

      // Set 1: started, ticked, shows its duration; set 2 is running.
      await app
        .getByRole("button", { name: "Demo Plank Satz 1 starten" })
        .click();
      await expect(app.getByText(/^läuft \d:\d\d$/)).toBeVisible();
      await app
        .getByRole("checkbox", { name: "Satz erledigt" })
        .first()
        .click();
      await expect(app.getByLabel(/^Satzdauer \d:\d\d$/)).toBeVisible();
      await app
        .getByRole("button", { name: "Demo Plank Satz 2 starten" })
        .click();
      await expect(app.getByText(/^läuft \d:\d\d$/)).toBeVisible();

      // The optional question: hint, eleven fields.
      await expect(
        app.getByText("Wie anstrengend war die Einheit?"),
      ).toBeVisible();
      await expect(
        app.getByText("freiwillig · 0 = gar nicht, 10 = maximal"),
      ).toBeVisible();
      const group = app.getByRole("group", {
        name: "Wie anstrengend war die Einheit?",
      });
      await expect(group.getByRole("button")).toHaveCount(11);
      const seven = group.getByRole("button", { name: "Anstrengung 7 von 10" });
      await seven.click();
      await expect(seven).toHaveAttribute("aria-pressed", "true");
      // Voluntary: no button of its own that sounds like leaving.
      await expect(
        app.getByRole("button", { name: "Überspringen" }),
      ).toHaveCount(0);

      await page.waitForTimeout(600);
      await page.locator("iframe").screenshot({
        path: `/tmp/w5-06-${theme === "light" ? "hell" : "dunkel"}.png`,
        animations: "disabled",
      });
      const axe = await new AxeBuilder({ page })
        .include(["iframe", "body"])
        .disableRules(["region", "page-has-heading-one", "landmark-one-main"])
        .analyze();
      expect(
        axe.violations
          .filter((v) => v.id !== "color-contrast")
          .map((v) => `${v.id}: ${v.nodes[0]?.html.slice(0, 160)}`),
      ).toEqual([]);

      await app.getByRole("button", { name: "Training beenden" }).click();
      await expect(app.getByText("Training gespeichert.")).toBeVisible();
      const workouts = await saved(page);
      expect(workouts).toHaveLength(1);
      expect(workouts[0]).toMatchObject({
        status: "completed",
        session_rpe: 7,
      });
      const sets = workouts[0]!.sets;
      // Only the ticked set was stored: seconds, reps 0, start and end of the taps.
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ duration_s: 45, reps: 0 });
      expect(sets[0]!.started_at_utc).toMatch(/Z$/);
      expect(Date.parse(sets[0]!.ended_at_utc!)).toBeGreaterThanOrEqual(
        Date.parse(sets[0]!.started_at_utc!),
      );
      expect(errors).toEqual([]);
    });
  });
}

test("leaving the question open and ticking without a start store neither", async ({
  page,
}) => {
  await withServer(async (base) => {
    const { app, errors } = await open(page, base, "?card=today");
    await app
      .getByRole("textbox", { name: "Demo Plank Satz 1 Sekunden" })
      .fill("50");
    await app.getByRole("checkbox", { name: "Satz erledigt" }).first().click();
    await app.getByRole("button", { name: "Training beenden" }).click();
    await expect(app.getByText("Training gespeichert.")).toBeVisible();
    const workouts = await saved(page);
    expect(workouts).toHaveLength(1);
    expect(workouts[0]!.session_rpe).toBeUndefined();
    const sets = workouts[0]!.sets;
    expect(sets).toHaveLength(1);
    expect(sets[0]).toMatchObject({ duration_s: 50, reps: 0 });
    // Without a start the beginning stays empty (A1 9.5), and so does the end.
    expect(sets[0]!.started_at_utc ?? null).toBeNull();
    expect(sets[0]!.ended_at_utc ?? null).toBeNull();
    expect(errors).toEqual([]);
  });
});

test("the running set survives leaving the card", async ({ page }) => {
  await withServer(async (base) => {
    const { app, errors } = await open(page, base, "?card=today");
    await app
      .getByRole("button", { name: "Demo Plank Satz 1 starten" })
      .click();
    await expect(app.getByText(/^läuft \d:\d\d$/)).toBeVisible();
    await app.getByRole("button", { name: "Dashboard", exact: true }).click();
    await expect(
      app.getByRole("heading", { name: "Dein Überblick" }),
    ).toBeVisible();
    await app.getByRole("button", { name: "Starten" }).first().click();
    await expect(app.getByText(/^läuft \d:\d\d$/)).toBeVisible();
    expect(errors).toEqual([]);
  });
});

test("an own cardio unit is ticked with minutes and the question", async ({
  page,
}) => {
  await withServer(async (base) => {
    // The plan answer does not carry cardio units yet: the card's own field
    // is added to the answer here, as the server will send it.
    await page.addInitScript(() => {
      const original = window.fetch.bind(window);
      const patch = (json: string) => {
        const message = JSON.parse(json);
        const plan = message?.result?.structuredContent?.plan;
        if (plan)
          plan.cardio_sessions = [
            {
              plan_cardio_session_id: "pfx-c-1",
              session_id: "pfx-s-cardio",
              session_name: "Cardio",
              session_order: 2,
              minutes: 30,
              intensity: "easy",
              modality: "bike",
              status: "active",
              row_revision: 1,
            },
          ];
        return JSON.stringify(message);
      };
      window.fetch = async (input, init) => {
        const response = await original(input, init);
        if (init?.method !== "POST") return response;
        const text = await response.clone().text();
        if (!text.includes("active_plan_version_id")) return response;
        const body = text.startsWith("{")
          ? patch(text)
          : text
              .split("\n")
              .map((line) =>
                line.startsWith("data: {")
                  ? `data: ${patch(line.slice(6))}`
                  : line,
              )
              .join("\n");
        return new Response(body, {
          status: response.status,
          headers: response.headers,
        });
      };
    });
    const sent: Record<string, unknown>[] = [];
    page.on("request", (request) => {
      const body = request.postData();
      if (request.method() !== "POST" || !body?.includes('"log_workout"'))
        return;
      const call = JSON.parse(body);
      if (call?.params?.name === "log_workout")
        sent.push(call.params.arguments);
    });
    const { app, errors } = await open(page, base, "?card=today");
    await expect(app.getByText("Cardio: Rad, locker")).toBeVisible();
    await expect(app.getByText("geplant 30 min")).toBeVisible();
    const minutes = app.getByRole("textbox", {
      name: "Cardio: Rad, locker Minuten",
    });
    await expect(minutes).toHaveValue("30");
    await minutes.fill("28");
    await app.getByRole("checkbox", { name: "Cardio erledigt" }).click();
    const group = app
      .getByRole("group", { name: "Wie anstrengend war die Einheit?" })
      .last();
    await group.getByRole("button", { name: "Anstrengung 4 von 10" }).click();
    await app.getByRole("button", { name: "Cardio speichern" }).click();
    await expect(app.getByText("Cardio gespeichert.")).toBeVisible();
    // The card sent one log_workout of kind cardio; the server accepted it.
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      kind: "cardio",
      minutes: 28,
      intensity: "easy",
      modality: "bike",
      session_rpe: 4,
      session_id: "pfx-s-cardio",
    });
    expect(errors).toEqual([]);
  });
});
