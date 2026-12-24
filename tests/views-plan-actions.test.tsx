/**
 * The plan screen on the active plan, tapped through against the real server:
 * what each tap writes, where a refusal stands, the way to an open draft.
 * The component library is replaced by plain elements. Synthetic data only.
 */
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newTrackerDataset } from "../src/server/account/catalog";
import { createHttpApp } from "../src/server/http";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { planFixtureDataset } from "../src/server/plan/fixture";
import type { TrainingPlanVersion } from "../src/shared/plan-contract";
import type { OnboardingView } from "../src/views/demo/model";
import { LivePlanScreen } from "../src/views/live/plan";
import { renderCard, type CardNode } from "./helpers/card-renderer";
import { NOTICE } from "./helpers/health-notice";

type Answer = {
  structuredContent?: unknown;
  isError?: boolean;
  meta?: Record<string, unknown>;
  content?: unknown;
};
/** One tool call; a test may hold it back or answer it itself. */
const host = vi.hoisted(() => ({
  call: (async () => ({})) as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>,
}));

vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: ReactNode }) => children,
  useCallTool: (name: string) => ({
    callToolAsync: (args: Record<string, unknown>) => host.call(name, args),
  }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));
vi.mock("@openai/apps-sdk-ui/components/Button", () => ({
  Button: (p: Record<string, any>) =>
    createElement(
      "button",
      { onClick: p.onClick, disabled: p.disabled || p.loading },
      p.children,
    ),
}));
vi.mock("@openai/apps-sdk-ui/components/Alert", () => ({
  Alert: (p: Record<string, ReactNode>) =>
    createElement("alert", null, p.title, p.description, p.actions),
}));
vi.mock("@openai/apps-sdk-ui/components/Input", () => ({
  Input: (p: Record<string, unknown>) =>
    createElement("input", {
      "aria-label": p["aria-label"],
      onChange: p.onChange,
      value: p.value,
    }),
}));
vi.mock("@openai/apps-sdk-ui/components/Indicator", () => ({
  LoadingDots: () => null,
}));
vi.mock("@openai/apps-sdk-ui/components/Badge", () => ({
  Badge: (p: { children: ReactNode }) => p.children,
}));
vi.mock("@openai/apps-sdk-ui/components/ShimmerText", () => ({
  ShimmerText: (p: { children: ReactNode }) => p.children,
}));

const rid = () => randomUUID();
const ex = (exercise_id: string, extra: object = {}) => ({
  exercise_id,
  target_sets: 5,
  rep_min: 3,
  rep_max: 5,
  ...extra,
});

let stop: (() => Promise<void>) | null = null;
afterEach(async () => {
  await stop?.();
  stop = null;
});

/** A finished setup with two sessions, and the plan screen on it. */
async function screen(options: { weekdays?: boolean } = {}) {
  const runtime = createFixtureOnboarding({
    dataset: newTrackerDataset(planFixtureDataset("empty").config.tracker_id),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: rid() });
  await service.updateProfile({
    request_id: rid(),
    profile: {
      path: "own_plan",
      person: {
        health_notice: NOTICE,
        sex: "male",
        body_weight_kg: 80,
        age_years: 30,
      },
      training: {
        primary_goal: "strength",
        experience: "intermediate",
        days_per_week: 2,
        session_minutes: 60,
        environment: "gym",
      },
    },
  });
  const day = (preferred_weekday: number) =>
    options.weekdays === false ? {} : { preferred_weekday };
  const submitted = await service.submitPlanProposal({
    request_id: rid(),
    name: "Zweier",
    origin: "ai_proposal",
    sessions: [
      {
        session_name: "Drücken",
        ...day(1),
        exercises: [
          ex("bench-press", { exercise_role: "main" }),
          ex("pec-deck", { target_sets: 4, rep_min: 12, rep_max: 15 }),
        ],
      },
      { session_name: "Beine", ...day(4), exercises: [ex("squat")] },
    ],
  });
  expect(submitted.ok, submitted.error?.message).toBe(true);
  const proposed = submitted.state!.plan!;
  const confirmed = await service.confirmPlan({
    request_id: rid(),
    confirmation: {
      plan_version_id: proposed.plan_version_id,
      row_revision: proposed.row_revision,
      confirmed: true,
    },
  });
  expect(confirmed.ok, confirmed.error?.message).toBe(true);
  const finished = await service.finishSetup({ request_id: rid() });
  expect(finished.ok, finished.error?.message).toBe(true);

  const http: Server = createHttpApp({
    workoutRuntime: runtime,
    allowedHosts: ["127.0.0.1", "localhost"],
  }).listen(0, "127.0.0.1");
  await new Promise((resolve) => http.once("listening", resolve));
  const client = new Client({ name: "synthetic-card-tests", version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(
      new URL(
        `http://127.0.0.1:${(http.address() as { port: number }).port}/mcp`,
      ),
    ),
  );
  const calls: { name: string; args: Record<string, any> }[] = [];
  const answer = async (name: string, args: Record<string, unknown>) => {
    const res = await client.callTool({ name, arguments: args });
    return { ...res, meta: res._meta } as Answer;
  };
  /** Tools a test answers itself or holds back. */
  const instead = new Map<string, () => Promise<Answer | undefined>>();
  host.call = async (name, args) => {
    calls.push({ name, args });
    return (await instead.get(name)?.()) ?? answer(name, args);
  };

  const card = await renderCard(
    <LivePlanScreen
      view={{ plan: null } as unknown as OnboardingView}
      onBack={() => {}}
      onAsk={() => {}}
    />,
  );
  stop = async () => {
    await card.unmount();
    await client.close();
    await new Promise<void>((resolve) => http.close(() => resolve()));
  };
  await card.until(
    () => card.root.text.includes("Drücken"),
    "the plan is shown",
  );

  const plans = async () => (await runtime.store.read()).plans;
  const draft = async () => {
    const row = (await plans()).find((p) => p.status === "draft");
    return row
      ? (
          await runtime.plans.getPlan({
            plan_version_id: row.plan_version_id,
          })
        ).plan
      : null;
  };
  /** The draft's sessions as name → weekday and exercise ids. */
  const stored = async () => {
    const plan = (await draft()) as TrainingPlanVersion;
    return Object.fromEntries(
      plan.sessions.map((s) => [
        s.session_name,
        {
          day: s.preferred_weekday ?? null,
          items: s.exercises.filter((e) => e.status === "active"),
          ids: s.exercises
            .filter((e) => e.status === "active")
            .map((e) => e.exercise_id),
        },
      ]),
    );
  };
  const writes = () => calls.filter((c) => c.name === "update_plan_draft");
  const settle = (count = 1) =>
    card.until(
      () =>
        writes().length >= count &&
        card.root.text.includes("Nicht übernehmen") &&
        card.root.all(
          (n) => n.type === "button" && n.props["aria-disabled"] === true,
        ).length === 0,
      "the change is stored",
    );
  /** Opens a session's card, where its day field and rows are. */
  const open = async (name: string) => {
    if (!card.root.all((n) => n.label === `Tag für ${name}`).length)
      // The session card: weekday, name, focus and "n Übungen".
      await card.tap(
        new RegExp(`^(Mo|Di|Mi|Do|Fr|Sa|So)?${name}.*Übung(en)?$`),
      );
    await card.until(
      () => card.root.all((n) => n.label === `Tag für ${name}`).length > 0,
      `the card of ${name}`,
    );
    return card.root.all((n) => n.label === `Tag für ${name}`)[0]!;
  };
  return {
    runtime,
    card,
    calls,
    instead,
    answer,
    writes,
    settle,
    open,
    draft,
    stored,
  };
}

const rowOf = (root: CardNode, name: string) =>
  root.all(
    (n) =>
      n.type === "li" &&
      n.props["data-row"] !== undefined &&
      n.text.includes(name),
  )[0]!;
const alerts = (within: CardNode) => within.all((n) => n.type === "alert");

describe("the day field on the active plan (G3)", () => {
  it("trades days with the session on a taken day", async () => {
    const s = await screen();
    const field = await s.open("Drücken");
    await s.card.tap("Montag", field);
    await s.card.tap("Donnerstag", field);
    await s.card.tap("Tage tauschen", field);
    await s.settle();
    const now = await s.stored();
    expect([now["Drücken"]!.day, now["Beine"]!.day]).toEqual([4, 1]);
    // The focus is back on the field, not lost with the tapped button.
    expect(s.card.focused()?.props["aria-haspopup"]).toBe("listbox");
  });

  it("puts both on one day when asked to", async () => {
    const s = await screen();
    const field = await s.open("Drücken");
    await s.card.tap("Montag", field);
    await s.card.tap("Donnerstag", field);
    await s.card.tap("Beide am Donnerstag", field);
    await s.settle();
    const now = await s.stored();
    expect([now["Drücken"]!.day, now["Beine"]!.day]).toEqual([4, 4]);
  });

  it("gives a plan without weekdays its first one", async () => {
    const s = await screen({ weekdays: false });
    const field = await s.open("Drücken");
    await s.card.tap("Tag wählen", field);
    await s.card.tap("Dienstag", field);
    await s.settle();
    const now = await s.stored();
    expect([now["Drücken"]!.day, now["Beine"]!.day]).toEqual([2, null]);
    // With one dated session the plan goes on everywhere once it counts.
    await s.card.tap("Übernehmen");
    await s.card.until(
      () => s.card.root.text.includes("„Zweier“ gilt ab jetzt."),
      "the change is applied",
    );
    for (const [tool, args] of [
      ["get_plan_card", {}],
      ["get_next_workout", {}],
      ["get_arnold_dashboard", { timezone: "Europe/Berlin" }],
      ["get_training_plan", {}],
    ] as const)
      expect((await s.answer(tool, args)).isError, tool).toBeFalsy();
  });
});

describe("rows of the active plan (G1, G2)", () => {
  it("removes on the second tap only", async () => {
    const s = await screen();
    await s.open("Drücken");
    await s.card.tap("Aktionen für Butterfly");
    await s.card.tap("Übung entfernen");
    expect(s.writes()).toHaveLength(0);
    await s.card.tap("Wirklich entfernen");
    await s.settle();
    expect((await s.stored())["Drücken"]!.ids).toEqual(["bench-press"]);
  });

  it("swaps for an exercise found by search and says how many were found", async () => {
    const s = await screen();
    await s.open("Drücken");
    await s.card.tap("Aktionen für Butterfly");
    await s.card.tap("Übung wechseln");
    await s.card.button("Abbrechen");
    await s.card.type("Übung suchen", "liegestütz");
    const status = () =>
      s.card.root
        .all((n) => n.props.role === "status")
        .map((n) => n.text)
        .join(" ");
    await s.card.until(() => /\d+ Treffer/.test(status()), "a hit count");
    await s.card.tap(/^Liegestütz/);
    await s.settle();
    const now = (await s.stored())["Drücken"]!;
    expect(now.ids[0]).toBe("bench-press");
    expect(now.ids[1]).toContain("push-up");
    expect(s.writes()[0]!.args.edits[0].type).toBe("replace_plan_exercise");
  });

  it("adds an accessory with accessory targets, not the main lift's", async () => {
    const s = await screen();
    await s.open("Drücken");
    await s.card.tap("Übung hinzufügen");
    await s.card.button("Abbrechen");
    await s.card.type("Übung suchen", "seitheben");
    await s.card.tap(/^Seitheben/);
    await s.settle();
    const now = (await s.stored())["Drücken"]!;
    const added = now.items.at(-1)!;
    expect(added.exercise_id).toContain("lateral-raise");
    // Like the butterfly (isolation), capped at three sets.
    expect([added.target_sets, added.rep_min, added.rep_max]).toEqual([
      3, 12, 15,
    ]);
  });

  it("keeps a second tap that arrives while the draft is being made", async () => {
    const s = await screen();
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    s.instead.set("create_plan_version", () => held.then(() => undefined));
    await s.open("Drücken");
    await s.card.tap("Aktionen für Butterfly");
    await s.card.tap("Übung entfernen");
    await s.card.tap("Wirklich entfernen");
    await s.open("Beine");
    await s.card.tap("Übung hinzufügen");
    await s.card.type("Übung suchen", "beinpresse");
    await s.card.tap(/^Beinpresse/);
    release();
    await s.settle(2);
    const now = await s.stored();
    expect(now["Drücken"]!.ids).toEqual(["bench-press"]);
    expect(now["Beine"]!.ids).toEqual(["squat", "leg-press"]);
  });
});

describe("refusals stand where the user tapped (G4)", () => {
  const refusal = async (): Promise<Answer> => ({
    isError: true,
    structuredContent: {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "So passt der Tag nicht.",
      },
    },
    content: [],
  });

  it("at the row, the day field and the add button", async () => {
    const s = await screen();
    s.instead.set("update_plan_draft", refusal);
    const field = await s.open("Drücken");
    await s.card.tap("Aktionen für Butterfly");
    await s.card.tap("Übung entfernen");
    await s.card.tap("Wirklich entfernen");
    await s.card.until(
      () => alerts(rowOf(s.card.root, "Butterfly")).length > 0,
      "an alert in the row",
    );
    expect(rowOf(s.card.root, "Butterfly").text).toContain(
      "So passt der Tag nicht.",
    );
    expect(alerts(rowOf(s.card.root, "Bankdrücken"))).toHaveLength(0);

    await s.card.tap("Montag", field);
    await s.card.tap("Dienstag", field);
    await s.card.until(
      () => alerts(field).length > 0,
      "an alert at the day field",
    );
    expect(field.text).toContain("Der Tag wurde nicht geändert");
  });

  it("leads from the tap to the draft that is already open", async () => {
    const s = await screen();
    const active = (await s.runtime.store.read()).plans.find(
      (p) => p.status === "active",
    )!;
    const made = await s.runtime.plans.createPlanVersion({
      request_id: rid(),
      source_plan_version_id: active.plan_version_id,
    });
    expect(made.ok, made.error?.message).toBe(true);
    const field = await s.open("Drücken");
    await s.card.tap("Montag", field);
    await s.card.tap("Dienstag", field);
    await s.card.until(
      () => alerts(field).length > 0,
      "an alert at the day field",
    );
    expect(field.text).toContain("Es gibt schon einen offenen Entwurf.");
    expect(s.writes()).toHaveLength(0);
    await s.card.tap("Entwurf öffnen", field);
    await s.card.until(
      () => s.card.root.text.includes("Dein Planentwurf"),
      "the draft is shown",
    );
  });
});

describe("the yes or no to a draft on the plan screen", () => {
  const changed = async () => {
    const s = await screen();
    const field = await s.open("Drücken");
    await s.card.tap("Montag", field);
    await s.card.tap("Dienstag", field);
    await s.settle();
    return s;
  };

  it("asks once more before it discards, in the words of the card", async () => {
    const s = await changed();
    await s.card.tap("Nicht übernehmen");
    expect(s.calls.some((c) => c.name === "archive_plan_draft")).toBe(false);
    // Locked for a moment against the second half of a double tap.
    await s.card.until(
      () =>
        s.card.root.all(
          (n) =>
            n.type === "button" &&
            n.text === "Wirklich verwerfen?" &&
            !n.props.disabled,
        ).length > 0,
      "the question can be answered",
    );
    await s.card.tap("Wirklich verwerfen?");
    await s.card.until(
      () =>
        s.card.root.text.includes(
          "Der Entwurf ist verworfen. Dein Plan bleibt, wie er ist.",
        ),
      "the draft is discarded",
    );
    expect(await s.draft()).toBeNull();
  });

  it("locks a draft the check refuses before the tap", async () => {
    const s = await screen();
    const active = (await s.runtime.store.read()).plans.find(
      (p) => p.status === "active",
    )!;
    await s.runtime.plans.createPlanVersion({
      request_id: rid(),
      source_plan_version_id: active.plan_version_id,
    });
    s.instead.set("validate_training_plan", async () => {
      const real = await s.answer("validate_training_plan", {
        plan_version_id: (await s.draft())!.plan_version_id,
        timezone: "Europe/Berlin",
      });
      return {
        ...real,
        structuredContent: {
          ...(real.structuredContent as object),
          valid: false,
          activatable: false,
        },
      };
    });
    const field = await s.open("Drücken");
    await s.card.tap("Montag", field);
    await s.card.tap("Dienstag", field);
    await s.card.until(() => alerts(field).length > 0, "the open draft");
    await s.card.tap("Entwurf öffnen", field);
    await s.card.until(
      () => s.card.root.text.includes("Mit Arnold anpassen"),
      "the draft is locked",
    );
    expect(s.card.root.text).toContain(
      "So lässt sich der Entwurf nicht übernehmen.",
    );
  });
});
