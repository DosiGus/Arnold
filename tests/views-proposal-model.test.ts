/**
 * The editable proposal rows (OBP-006): which pill, which text, the warm-up
 * line, the missing weights and the wheel's steps. Pure mapping.
 */
import { builtInHintKeys } from "../src/shared/plan-hint-keys.js";
import {
  cardioLine,
  compressFindings,
  findingsAndWishes,
  planExtrasOf,
  stripKindsOf,
} from "../src/views/model/plan-v2.js";
import { describe, expect, it } from "vitest";
import type { OnboardingState } from "../src/shared/onboarding-contract";
import {
  doubleTapGuard,
  estimableLoadsOf,
  loadNoteOf,
  sparedNoteOf,
  loadWheelOf,
  missingLoadsOf,
  missingLoadsText,
  movedIds,
  proposalLoadOf,
  proposalSessionsOf,
  runRowsOf,
  withRunPaces,
  warmupLineOf,
} from "../src/views/model/onboarding";

const item = (
  plan_item_id: string,
  exercise_name: string,
  target_load_kg: number | null,
  target_load_basis: string | null,
) => ({
  plan_item_id,
  exercise_name,
  target_load_kg,
  target_load_basis,
  status: "active",
  target_sets: 3,
  rep_min: 8,
  rep_max: 10,
});

const state = {
  plan: {
    sessions: [
      {
        session_id: "s1",
        exercises: [
          item("a", "Bankdrücken", 60, "total"),
          item("b", "Schulterdrücken", 14, "per_implement"),
          item("c", "Latzug", null, "machine_display"),
          item("d", "Liegestütze", null, "bodyweight_only"),
          { ...item("e", "Alt", 10, "total"), status: "removed" },
        ],
      },
    ],
  },
  load_estimates: [{ plan_item_id: "a", lighter: 55, normal: 60, heavier: 65 }],
  proposal: {
    sessions: [
      {
        session_id: "s1",
        warmup: {
          general_minutes: 5,
          plan_item_id: "a",
          exercise_name: "Bankdrücken",
          sets: [
            { reps: 8, load_kg: 27.5 },
            { reps: 3, load_kg: 40 },
          ],
          note: null,
        },
        exercises: [
          {
            plan_item_id: "a",
            equipment_label: "Langhantel",
            can_have_load: true,
          },
          {
            plan_item_id: "b",
            equipment_label: "Kurzhantel",
            can_have_load: true,
          },
          {
            plan_item_id: "c",
            equipment_label: "Maschine",
            can_have_load: true,
          },
          {
            plan_item_id: "d",
            equipment_label: "Körpergewicht",
            can_have_load: false,
          },
        ],
      },
    ],
  },
} as unknown as OnboardingState;

describe("the proposal rows", () => {
  const session = proposalSessionsOf(state).get("s1")!;

  it("shows estimate, set weight, open weight and bodyweight", () => {
    expect(session.rows.map((r) => r.load.text)).toEqual([
      "≈ 60 kg",
      "14 kg",
      "Gewicht offen",
      "Körpergewicht",
    ]);
    expect(session.rows.map((r) => r.load.kind)).toEqual([
      "estimated",
      "set",
      "open",
      "bodyweight",
    ]);
  });

  it("adds per dumbbell and the equipment line, never removed rows", () => {
    const b = session.rows[1]!;
    expect(b.load.kind !== "bodyweight" && b.load.suffix).toBe("je Hantel");
    expect(session.rows[0]!.detail).toBe("Langhantel · 3 × 8–10");
    expect(session.rows.map((r) => r.name)).not.toContain("Alt");
  });

  it("writes the warm-up in German numbers", () => {
    expect(session.warmup).toBe(
      "Aufwärmen: 5 Min. locker, dann Bankdrücken 8 × 27,5 kg und 3 × 40 kg",
    );
    expect(
      warmupLineOf({
        general_minutes: 5,
        plan_item_id: null,
        exercise_name: null,
        sets: [],
        note: "Erster Satz leicht.",
      }),
    ).toBe("Aufwärmen: 5 Min. locker. Erster Satz leicht.");
  });

  it("counts only open weights that can be set", () => {
    const sessions = proposalSessionsOf(state);
    expect(missingLoadsOf(sessions)).toBe(1);
    expect(missingLoadsText(1)).toBe("Bei 1 Übung fehlt noch ein Gewicht.");
    expect(missingLoadsText(3)).toBe("Bei 3 Übungen fehlt noch ein Gewicht.");
  });

  it("writes a decimal weight with a comma", () => {
    expect(
      proposalLoadOf({
        kg: 22.5,
        canHaveLoad: true,
        estimated: true,
        basis: "total",
      }).text,
    ).toBe("≈ 22,5 kg");
  });
});

describe("a weight below what the equipment allows (stress test 6)", () => {
  const light = {
    ...state,
    proposal: {
      sessions: [
        {
          ...state.proposal!.sessions[0]!,
          exercises: state.proposal!.sessions[0]!.exercises.map((e) =>
            e.plan_item_id === "c" ? { ...e, lightest_kg: 5 } : e,
          ),
        },
      ],
    },
  } as unknown as OnboardingState;

  it("says why it stays open and offers no estimate for it", () => {
    const rows = proposalSessionsOf(light).get("s1")!.rows;
    expect(rows[2]!.load.text).toBe("Gewicht offen");
    expect(rows[2]!.loadNote).toContain("Schon 5 kg wären mehr");
    expect(rows[0]!.loadNote).toBeNull();
    expect(missingLoadsOf(proposalSessionsOf(light))).toBe(0);
  });
});

describe("an empty bar that is too heavy (tester finding M5)", () => {
  const bar = (label: string) =>
    ({
      ...state,
      proposal: {
        sessions: [
          {
            ...state.proposal!.sessions[0]!,
            exercises: state.proposal!.sessions[0]!.exercises.map((e) =>
              e.plan_item_id === "c"
                ? { ...e, equipment_label: label, lightest_kg: 20 }
                : e,
            ),
          },
        ],
      },
    }) as unknown as OnboardingState;

  it("names the bar's weight and what to take instead", () => {
    const row = proposalSessionsOf(bar("Langhantel")).get("s1")!.rows[2]!;
    expect(row.loadNote).toBe(
      "Die Stange wiegt schon 20 kg, das ist für den Anfang zu schwer. Tausche die Übung gegen eine mit Kurzhanteln oder an der Maschine.",
    );
    expect(row.loadNote).not.toContain("Schon 20 kg wären mehr");
  });

  it("keeps the general sentence for other equipment", () => {
    expect(
      proposalSessionsOf(bar("Multipresse")).get("s1")!.rows[2]!.loadNote,
    ).toContain("Schon 20 kg wären mehr");
  });

  it("says it carefully when nothing about the body is known", () => {
    expect(loadNoteOf(20, "total", false, "Langhantel")).toContain(
      "Ohne Angaben zu deinem Körper",
    );
    expect(loadNoteOf(20, "total", false, "Langhantel")).toContain(
      "Die Stange wiegt schon 20 kg",
    );
  });
});

describe("a hint under an exercise that loads a spared area (K2)", () => {
  it("words one area and several areas in plain German", () => {
    expect(sparedNoteOf(["knee"])).toBe(
      "Belastet dein Knie etwas. Geh langsam und hör auf, wenn es schmerzt.",
    );
    expect(sparedNoteOf(["shoulder", "knee", "lower_back"])).toBe(
      "Belastet deine Schulter, dein Knie und deinen unteren Rücken etwas. Geh langsam und hör auf, wenn es schmerzt.",
    );
    expect(sparedNoteOf([])).toBeNull();
    expect(sparedNoteOf(undefined)).toBeNull();
  });

  it("takes the areas the server names per position", () => {
    const flagged = {
      ...state,
      proposal: {
        sessions: [
          {
            ...state.proposal!.sessions[0]!,
            exercises: state.proposal!.sessions[0]!.exercises.map((e) =>
              e.plan_item_id === "c" ? { ...e, spared_areas: ["knee"] } : e,
            ),
          },
        ],
      },
    } as unknown as OnboardingState;
    const rows = proposalSessionsOf(flagged).get("s1")!.rows;
    expect(rows[2]!.sparedNote).toContain("Belastet dein Knie etwas");
    expect(rows[0]!.sparedNote).toBeNull();
  });
});

describe("a band exercise (stress test, small items)", () => {
  const pill = (equipment: string) =>
    proposalLoadOf({
      kg: null,
      canHaveLoad: false,
      estimated: false,
      basis: "bodyweight_only",
      equipment,
    }).text;

  it("says Band, not Körpergewicht", () => {
    expect(pill("Widerstandsband")).toBe("Band");
    expect(pill("Körpergewicht")).toBe("Körpergewicht");
  });
});

describe("weights Arnold has no estimate for (U10)", () => {
  const withOpen = (exercise_id: string) =>
    ({
      ...state,
      plan: {
        ...state.plan!,
        sessions: state.plan!.sessions.map((s) => ({
          ...s,
          exercises: s.exercises.map((e) =>
            e.plan_item_id === "c" ? { ...e, exercise_id } : e,
          ),
        })),
      },
    }) as unknown as OnboardingState;

  it("offers the estimate only where there is one", () => {
    const assisted = proposalSessionsOf(withOpen("assisted-pull-up-machine"));
    expect(missingLoadsOf(assisted)).toBe(1);
    expect(estimableLoadsOf(assisted)).toBe(0);
    expect(assisted.get("s1")!.rows[2]!.noEstimate).toBe(true);
    const bench = proposalSessionsOf(withOpen("bench-press"));
    expect(estimableLoadsOf(bench)).toBe(1);
  });
});

describe("a double tap on „Hierhin verschieben“", () => {
  it("counts once", () => {
    let at = 1000;
    const tap = doubleTapGuard(() => at);
    expect(tap()).toBe(true);
    at += 120;
    expect(tap()).toBe(false);
    at += 900;
    expect(tap()).toBe(true);
  });
});

describe("the weight wheel", () => {
  it("steps 2,5 kg around a total weight", () => {
    const w = loadWheelOf(60, "total");
    expect(w.value).toBe(60);
    expect(w.values).toContain(57.5);
    expect(w.values).toContain(62.5);
    expect(w.values[0]).toBe(10);
    expect(w.values.at(-1)).toBe(110);
  });

  it("steps 1 kg, then 2 kg per dumbbell and keeps an odd current weight", () => {
    const w = loadWheelOf(13, "per_implement");
    expect(w.values.slice(0, 3)).toEqual([1, 2, 3]);
    expect(w.values).toContain(12);
    expect(w.values).toContain(13);
    expect(w.values).toContain(14);
  });

  it("starts at the smallest weight without one", () => {
    expect(loadWheelOf(null, "total").value).toBe(2.5);
    expect(loadWheelOf(null, "per_implement").value).toBe(1);
  });
});

describe("moving a row", () => {
  it("moves one id and leaves the rest in order", () => {
    expect(movedIds(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(movedIds(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(movedIds(["a", "b"], 1, 1)).toEqual(["a", "b"]);
  });
});

/* ------------------------------------------------ W7-02: planner v2 extras */

describe("planExtrasOf (route v2)", () => {
  const item = (id: string, over: Record<string, unknown> = {}) => ({
    plan_item_id: id,
    status: "active",
    target_sets: 3,
    target_seconds: null,
    superset_group: null,
    ...over,
  });
  const plan = (over: Record<string, unknown> = {}) =>
    ({
      sessions: [
        {
          exercises: [
            item("i1", { target_seconds: 45, superset_group: 1 }),
            item("i2", { superset_group: 1 }),
            item("i3", { superset_group: 2 }),
          ],
        },
      ],
      cardio_sessions: [
        {
          session_id: "c1",
          session_name: "Cardio",
          preferred_weekday: 6,
          minutes: 30,
          intensity: "easy",
          modality: "bike",
          status: "active",
        },
      ],
      ...over,
    }) as unknown as Parameters<typeof planExtrasOf>[0];
  const week = (leg: boolean) =>
    ({
      week: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
        weekday,
        kinds: weekday === 1 ? ["strength"] : [],
        ...(leg
          ? {
              leg_load: weekday === 1 ? "heavy" : "none",
              minutes: weekday === 1 ? 60 : null,
              ...(weekday === 1 ? { optional_minutes: 20 } : {}),
            }
          : {}),
      })),
    }) as unknown as Parameters<typeof planExtrasOf>[1];

  describe("hints of the card", () => {
    const hint = (code: string, scope: Record<string, unknown> = {}) => ({
      code,
      class: "hint",
      status: "open",
      message_de: code,
      scope,
    });
    const check = (...findings: unknown[]) =>
      ({ findings }) as unknown as NonNullable<
        Parameters<typeof planExtrasOf>[2]
      >;
    const shown = (
      validation: NonNullable<Parameters<typeof planExtrasOf>[2]>,
      opts: Parameters<typeof planExtrasOf>[3],
    ) =>
      (planExtrasOf(plan(), week(true), validation, opts)?.findings ?? []).map(
        (f) => f.key.split("|")[0],
      );
    const built = check(
      hint("frequency_below_two", { muscle_group: "legs" }),
      hint("cardio_gap"),
    );

    it("the untouched proposal shows only what follows from an answer", () => {
      expect(shown(built, { ownChoicesOnly: true })).toEqual(["cardio_gap"]);
    });

    it("after an edit the hints the proposal already had stay out, a new one shows", () => {
      const hidden = new Set(builtInHintKeys(built.findings ?? []));
      const edited = check(
        hint("frequency_below_two", { muscle_group: "legs" }),
        hint("sets_per_session_high", { muscle_group: "arms" }),
        hint("cardio_gap"),
      );
      expect(shown(edited, { hidden })).toEqual([
        "sets_per_session_high",
        "cardio_gap",
      ]);
      // Without the kept keys (own plan, storage gone) every hint is shown.
      expect(shown(edited, {})).toHaveLength(3);
    });

    it("two run hints with the same advice: the one with the figures stays", () => {
      expect(
        shown(check(hint("hard_share_high"), hint("easy_share_min")), {}),
      ).toEqual(["hard_share_high"]);
      expect(shown(check(hint("easy_share_min")), {})).toEqual([
        "easy_share_min",
      ]);
    });
  });

  it("gives hold time in seconds and superset brackets A1/A2, none for a group of one", () => {
    const x = planExtrasOf(plan(), week(true))!;
    expect(x.items.get("i1")).toEqual({ hold: "3 × 45 s", superset: "A1" });
    expect(x.items.get("i2")).toEqual({ hold: null, superset: "A2" });
    expect(x.items.has("i3")).toBe(false);
  });

  it("shows leg load and minutes per day, cardio as a fourth kind", () => {
    const x = planExtrasOf(plan(), week(true))!;
    // OR-108: 60 minutes count, 20 more are voluntary extras.
    expect(x.days![0]).toMatchObject({
      leg: "heavy",
      minutes: 60,
      optionalMinutes: 20,
    });
    expect(x.days![1]).toMatchObject({ optionalMinutes: 0 });
    expect(x.days![5]!.kinds).toEqual(["cardio"]);
    expect(x.cardio[0]).toMatchObject({ weekday: 6, minutes: 30 });
    expect(cardioLine(x.cardio[0]!)).toBe("Rad · locker · 30 Min.");
    expect(
      stripKindsOf([["strength"], [], [], [], [], [], []], x.cardio)[5],
    ).toEqual(["cardio"]);
  });

  it("is null for a plan of route v1 (no leg load, hold, superset, cardio, findings)", () => {
    const v1 = plan({
      sessions: [{ exercises: [item("i1")] }],
      cardio_sessions: undefined,
    });
    expect(planExtrasOf(v1, week(false))).toBeNull();
  });

  it("shows 'Auf deinen Wunsch' only for a stored exception (I-11)", () => {
    const finding = (status: string) => ({
      code: "run_inside_heavy_leg_session",
      class: "overridable",
      status,
      scope: { weekday: 6 },
      message_de: "Der Lauf liegt am Beintag.",
      fix_hint_de: "Verschiebe den Lauf.",
      drawback_de: "müde Beine",
    });
    const stored = [
      {
        code: "run_inside_heavy_leg_session",
        scope: { weekday: 6 },
        user_wording: "Das passt mir so.",
        drawback_de: "müde Beine",
        created_at: "x",
      },
    ];
    const withWish = findingsAndWishes(
      [finding("overridden_pending")] as never,
      stored as never,
    );
    expect(withWish.findings).toEqual([]);
    expect(withWish.wishes).toEqual([
      expect.objectContaining({
        wording: "Das passt mir so.",
        drawback: "müde Beine",
        rule: "Der Lauf liegt am Beintag.",
      }),
    ]);
    // Overridden by the check but nothing stored: an ordinary finding.
    const without = findingsAndWishes([finding("overridden")] as never, []);
    expect(without.wishes).toEqual([]);
    expect(without.findings[0]).toMatchObject({
      label: "Ausnahme möglich",
      message: "Samstag: Der Lauf liegt am Beintag.",
      hint: "Verschiebe den Lauf.",
    });
  });
});

describe("runRowsOf", () => {
  it("names duration, where, effort and the hint of a planned run", () => {
    const r = runRowsOf({
      run_type: "base",
      template: { minutes: [30, 40], environment: "outdoor" },
    });
    expect(r.summary).toBe("30–40 Min.");
    expect(r.items.map((i) => i.name)).toEqual(["Dauer", "Ort", "Anstrengung"]);
    expect(r.items.at(-1)!.detail).toBe("2–4 von 10");
    expect(r.items.at(-1)!.note).toContain("Zone 2");
  });

  it("writes a distance in km with a comma", () => {
    const r = runRowsOf({
      run_type: "long",
      template: { meters: [8500, 10000] },
    });
    expect(r.summary).toBe("8,5–10 km");
  });
});

describe("withRunPaces", () => {
  const plan = {
    split: "x",
    days: [
      {
        id: "r1",
        kind: "run",
        name: "Lauf",
        focus: "Grundlage",
        runType: "base",
        exercises: [
          {
            id: "a",
            name: "Dauer",
            detail: "30 Min.",
            sets: null,
            reps: "",
            kg: null,
            estimated: false,
          },
          {
            id: "b",
            name: "Anstrengung",
            detail: "2–4 von 10",
            sets: null,
            reps: "",
            kg: null,
            estimated: false,
          },
        ],
      },
    ],
  } as unknown as Parameters<typeof withRunPaces>[0];
  const ref = { distance_m: 5000, time_s: 1500, date: "2026-12-01" };

  it("puts the pace row before the effort row, from the reference", () => {
    const out = withRunPaces(plan, ref, "2026-12-06");
    const names = out.days[0]!.exercises.map((e) => e.name);
    expect(names).toEqual(["Dauer", "Tempo", "Anstrengung"]);
    expect(out.days[0]!.exercises[1]!.detail).toMatch(/^\d:\d\d–\d:\d\d \/km$/);
  });

  it("changes nothing without a reference", () => {
    expect(withRunPaces(plan, undefined, "2026-12-06")).toBe(plan);
  });
});

describe("compressFindings", () => {
  const row = (key: string, subject: string, text: string) => ({
    key,
    label: "Hinweis",
    tone: "info" as const,
    message: `${subject}: ${text}`,
    hint: null,
    subject,
    text,
  });
  it("says a double sentence once and merges the same sentence over groups", () => {
    const out = compressFindings([
      row(
        "a",
        "Schultern",
        "Sehr viele Sätze für eine Muskelgruppe in einer Einheit.",
      ),
      row(
        "b",
        "Schultern",
        "Sehr viele Sätze für eine Muskelgruppe in einer Einheit.",
      ),
      row(
        "c",
        "Beine hinten",
        "Diese Muskelgruppe ist nur einmal pro Woche dran.",
      ),
      row(
        "d",
        "Beine vorn",
        "Diese Muskelgruppe ist nur einmal pro Woche dran.",
      ),
    ]);
    expect(out.map((r) => r.message)).toEqual([
      "Schultern: Sehr viele Sätze für eine Muskelgruppe in einer Einheit.",
      "Beine hinten und Beine vorn: Diese Muskelgruppen sind nur einmal pro Woche dran.",
    ]);
  });
});
