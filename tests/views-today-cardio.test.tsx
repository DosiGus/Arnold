/**
 * Own cardio of the day from its row on the overview to the stored entry, the
 * one main button of "Heute", the exercise list of the running training and
 * the goals screen after a failed reload. Synthetic data only.
 */
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { STARTER_EXERCISES } from "../src/shared/exercise-starter-catalog";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";
import { LiveCardioScreen } from "../src/views/live/cardio";
import { ExercisePicker } from "../src/views/live/exercise-picker";
import { LiveGoalsScreen } from "../src/views/live/goals";
import { cardioDayOf, type CardioDay } from "../src/views/model/training";
import { buildDashboardView } from "../src/server/arnold-presenter";
import { planFixtureDataset } from "../src/server/plan/fixture";
import { createFixtureLogging } from "../src/server/workout/fixture";
import { renderCard } from "./helpers/card-renderer";

const host = vi.hoisted(() => ({
  calls: [] as { name: string; args: Record<string, unknown> }[],
  answer: (async () => ({})) as (
    name: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>,
}));
vi.mock("skybridge/web", () => ({
  DataLLM: ({ children }: { children: ReactNode }) => children ?? null,
  useCallTool: (name: string) => ({
    callToolAsync: (args: Record<string, unknown>) => {
      host.calls.push({ name, args });
      return host.answer(name, args);
    },
  }),
  useToolInfo: () => ({ isPending: true }),
  useOpenExternal: () => () => {},
  useSendFollowUpMessage: () => () => {},
}));
vi.mock("@openai/apps-sdk-ui/components/Button", () => ({
  Button: (p: Record<string, any>) =>
    createElement(
      "button",
      {
        onClick: p.onClick,
        disabled: p.disabled || p.loading,
        "aria-label": p["aria-label"],
      },
      p.children,
    ),
}));
vi.mock("@openai/apps-sdk-ui/components/Checkbox", () => ({
  Checkbox: (p: Record<string, any>) =>
    createElement("button", {
      "aria-label": p["aria-label"],
      onClick: () => p.onCheckedChange(!p.checked),
    }),
}));
vi.mock("@openai/apps-sdk-ui/components/Alert", () => ({
  Alert: (p: Record<string, ReactNode>) =>
    createElement("alert", null, p.title, p.description),
}));
vi.mock("@openai/apps-sdk-ui/components/Input", () => ({
  Input: (p: Record<string, unknown>) =>
    createElement("input", {
      "aria-label": p["aria-label"],
      onChange: p.onChange,
      value: p.value,
    }),
}));
vi.mock("@openai/apps-sdk-ui/components/Select", () => ({
  Select: () => null,
}));
vi.mock("@openai/apps-sdk-ui/components/Indicator", () => ({
  LoadingDots: () => null,
  CircularProgress: () => null,
}));

const day = (id: string): CardioDay => ({
  units: [
    {
      sessionId: id,
      planVersionId: "pv",
      name: "Cardio",
      minutes: 30,
      intensity: "easy",
      modality: "bike",
    },
  ],
  done: [],
});
const noop = () => {};
const refusal = (code: string, message: string) => ({
  isError: true,
  structuredContent: {
    ok: false,
    replayed: false,
    result: null,
    error: { code, message, retryable: false, details: [] },
  },
  content: [{ type: "text", text: message }],
});

beforeEach(() => {
  host.calls = [];
});

/** Answers as the server does, from a real write. */
async function stored() {
  const r = createFixtureLogging();
  const response = await r.service.execute("log_workout", {
    request_id: "seed",
    workout_date_local: "2026-10-20",
    timezone: "Europe/Berlin",
    kind: "cardio",
    minutes: 30,
  });
  return { structuredContent: response, content: [] };
}

describe("the dashboard answer", () => {
  it("carries the unit of its weekday, from the plan to the card", () => {
    const on = (date: string) => ({
      ...buildDashboardView(
        planFixtureDataset("hold_cardio"),
        { generatedAt: `${date}T12:00:00Z` },
        { reference_date: date },
      ),
      reference: {
        date,
        timezone: "Europe/Berlin",
        source: "timezone" as const,
      },
    });
    // The plan names Saturday.
    expect(cardioDayOf(on("2026-04-11")).units).toMatchObject([
      { sessionId: "pfx-s-cardio", planVersionId: "pfx-hold", minutes: 30 },
    ]);
    expect(cardioDayOf(on("2026-04-10"))).toEqual({ units: [], done: [] });
  });
});

describe("the cardio screen", () => {
  it("stores the unit once and then only shows it as done", async () => {
    const answer = await stored();
    host.answer = async () => answer;
    const card = await renderCard(
      <LiveCardioScreen day={day("a")} sessionId="a" onBack={noop} />,
    );
    expect(card.root.text).toContain("geplant 30 Min.");
    await card.tap("Cardio erledigt");
    await card.tap("Cardio speichern");
    await card.until(
      () => card.root.text.includes("Cardio gespeichert."),
      "saved",
    );
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({
      name: "log_workout",
      args: { kind: "cardio", session_id: "a", minutes: 30 },
    });
    expect(card.buttons("Cardio speichern")).toEqual([]);
    expect(card.buttons("Zum Dashboard")).toHaveLength(1);
  });

  it("asks when it is stored already, and adds only after the yes", async () => {
    const answer = await stored();
    host.answer = async (_name, args) =>
      args.confirm_duplicate ? answer : refusal("DUPLICATE_WORKOUT", "schon");
    const card = await renderCard(
      <LiveCardioScreen day={day("b")} sessionId="b" onBack={noop} />,
    );
    await card.tap("Cardio erledigt");
    await card.tap("Cardio speichern");
    await card.until(
      () => card.root.text.includes("schon eingetragen"),
      "question",
    );
    const yes = () => card.buttons("Zusätzlich speichern")[0]!;
    await card.until(() => !yes().props.disabled, "unlocked");
    await card.tap("Zusätzlich speichern");
    await card.until(
      () => card.root.text.includes("Cardio gespeichert."),
      "saved",
    );
    const [first, second] = host.calls.map((c) => c.args);
    expect(first).not.toHaveProperty("confirm_duplicate");
    expect(second!.request_id).not.toBe(first!.request_id);
  });

  it("shows what is done today without a form", async () => {
    const card = await renderCard(
      <LiveCardioScreen
        day={{
          units: [],
          done: [{ id: "w", sessionId: "c", name: "Cardio", minutes: 28 }],
        }}
        sessionId="c"
        onBack={noop}
      />,
    );
    expect(card.root.text).toContain("Heute erledigt · 28 Min.");
    expect(card.buttons("Cardio erledigt")).toEqual([]);
  });
});

describe("another exercise for today's training", () => {
  const own = { exercise_id: "own-1", name_de: "Demo Zugschlitten" };
  const catalog = [
    ...STARTER_EXERCISES.map((e) => ({
      exercise_id: e.exercise_id,
      name_de: e.name_de,
      equipment: e.equipment_label,
    })),
    { ...own, equipment: "Schlitten" },
  ] as unknown as Parameters<typeof ExercisePicker>[0]["catalog"];
  const picker = (
    onPick: (e: { exercise_id: string }) => void = noop,
    place: Parameters<typeof ExercisePicker>[0]["place"] = null,
  ) =>
    renderCard(
      <ExercisePicker
        title="Übung hinzufügen"
        place={place}
        catalog={catalog}
        taken={(id) => id === "bench-press"}
        onPick={onPick}
        onClose={noop}
      />,
    );

  it("finds the user's own one, with equipment and the count of hits", async () => {
    const onPick = vi.fn();
    const card = await picker(onPick);
    expect(card.root.text).toContain("Nur für heute, dein Plan bleibt.");
    await card.type("Übung suchen", "zugschlitten");
    expect(card.root.text).toContain("1 Treffer");
    await card.tap("Demo ZugschlittenSchlitten");
    expect(onPick).toHaveBeenCalledWith(expect.objectContaining(own));
    expect(host.calls).toEqual([]);
  });

  it("finds by muscle, and stays searchable when suggestions fail", async () => {
    host.answer = async () => {
      throw new Error("offline");
    };
    const card = await picker(noop, { planItemId: "i", planVersionId: "v" });
    await card.until(
      () => card.root.text.includes("lassen sich gerade nicht laden"),
      "failure",
    );
    expect(card.buttons("Erneut versuchen")).toHaveLength(1);
    await card.type("Übung suchen", "trizeps");
    expect(card.root.text).toMatch(/\d+ Treffer/);
    expect(card.root.text).not.toContain("lassen sich gerade nicht laden");
  });
});

describe("a goal that is stored while the list cannot be read again", () => {
  it("says that it is stored and offers to read again", async () => {
    const answer = await stored();
    host.answer = async () => answer;
    let online = false;
    const source = {
      home: {
        goals: [
          {
            goal_id: "g",
            row_revision: 1,
            kind: "body_weight",
            exercise_id: null,
            name: "Körpergewicht",
            unit: "kg",
            load_basis: null,
            run_distance_m: null,
            target_value: 80,
            start_value: 85,
            current_value: 84,
            current_date: "2026-10-20",
            progress: 0.2,
            achieved: false,
            points: [],
          },
        ],
        body_weight: null,
      },
      exercises: [],
    } as unknown as ArnoldDashboardView;
    const card = await renderCard(
      <LiveGoalsScreen
        source={source}
        onBack={noop}
        onRefresh={async () => {
          if (!online) throw new Error("offline");
        }}
      />,
    );
    await card.tap(/^Körpergewicht/);
    await card.type("Zielwert", "79");
    await card.tap("Speichern");
    await card.until(
      () => card.root.text.includes("Gespeichert. Die Anzeige"),
      "notice",
    );
    online = true;
    await card.tap("Anzeige neu laden");
    await card.until(
      () => !card.root.text.includes("Gespeichert. Die Anzeige"),
      "gone",
    );
    expect(
      host.calls.filter((c) => c.name === "update_training_goal"),
    ).toHaveLength(1);
  });
});
