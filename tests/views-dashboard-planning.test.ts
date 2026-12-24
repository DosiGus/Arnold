/**
 * What the planner adds to the overview and the recap (W7-03, ARN-WP): the
 * model only maps fields of the answer, shows nothing without them and
 * computes nothing. Synthetic data only.
 */
import { describe, expect, it } from "vitest";
import { buildDashboardView } from "../src/server/arnold-presenter";
import { demoHistoryDataset } from "../src/server/plan/demo-history";
import type { ArnoldDashboardView } from "../src/shared/arnold-view";
import type {
  ReviewOfferView,
  WeekLoadView,
} from "../src/shared/recap-contract";
import { dashboardModel, planningNotes } from "../src/views/model/dashboard";
import { recapModel, offerToShow } from "../src/views/model/recap";

const base = buildDashboardView(
  demoHistoryDataset("2026-11-03"),
  { generatedAt: "2026-11-03T18:00:00Z" },
  { reference_date: "2026-11-03" },
);
const view = (extra: Partial<ArnoldDashboardView>): ArnoldDashboardView => ({
  ...base,
  recap: null,
  ...extra,
});

const load = (over: Partial<WeekLoadView> = {}): WeekLoadView => ({
  week_start_local: "2026-11-02",
  sessions: [],
  week_load_au: 1580,
  known_share: 1,
  reference_load_au: 1200,
  ratio: 1.3,
  finding: "week_load_above_reference",
  low_weeks_in_row: 0,
  ...over,
});

describe("overview notes", () => {
  it("shows nothing new without the fields (old server)", () => {
    expect(planningNotes(view({}))).toBeNull();
    expect(dashboardModel(view({})).planning).toBeUndefined();
  });

  it("week load: figures of the server, only with a finding", () => {
    const n = planningNotes(view({ week_load: load() }));
    expect(n?.weekLoad?.text).toContain("130 % von dem, was dein Plan vorsah");
    expect(n?.weekLoad?.text).not.toContain("AU");
    expect(
      planningNotes(view({ week_load: load({ finding: null }) })),
    ).toBeNull();
  });

  it("unknown load stays unknown, never 0", () => {
    const n = planningNotes(
      view({ week_load: load({ week_load_au: null, known_share: 0.5 }) }),
    );
    expect(n?.weekLoad?.text).not.toMatch(/AU|\b0\b/);
    expect(n?.weekLoad?.footnote).toContain("Nicht für alle");
  });

  it("rest hint: the server's sentence", () => {
    const n = planningNotes(
      view({
        rest_hint: {
          exercise_id: "e-1",
          kind: "short_rests",
          message_de: "Im Schnitt 60 statt 120 Sekunden.",
        },
      }),
    );
    expect(n?.restHint?.title).toContain("kürzer");
    expect(n?.restHint?.text).toBe("Im Schnitt 60 statt 120 Sekunden.");
  });

  it("watch offer: yes sends the prepared adjustment, no the offer id", () => {
    const offer = {
      offer_id: "2026-11-03:s-1:lighter",
      kind: "lighter" as const,
      groups: ["heart" as const, "sleep" as const],
      message_de: "Herz und Schlaf sind heute schlechter als sonst.",
      apply: {
        tool: "create_plan_adjustment" as const,
        input: { kind: "today" as const, lighter: true as const },
      },
    };
    const o = planningNotes(view({ readiness_offer: offer }))?.offers[0];
    expect(o?.offerId).toBe(offer.offer_id);
    expect(o?.yes?.input).toEqual(offer.apply.input);
    expect(o?.basis).toBe("Basis: Herzwerte, Schlaf");
    expect(o?.talk).toBeNull();
  });

  it("move has no adjustment: it is talked through", () => {
    const o = planningNotes(
      view({
        readiness_offer: {
          offer_id: "2026-11-03:s-1:move",
          kind: "move",
          groups: ["self"],
          message_de: "Verschieben?",
          apply: null,
        },
      }),
    )?.offers[0];
    expect(o?.yes).toBeNull();
    expect(o?.talk?.sentence).toContain("verschieben");
  });

  it("one-time old-plan offer uses the offer id plan-rules-offer", () => {
    const o = planningNotes(view({ plan_rules_offer: true }))?.offers[0];
    expect(o?.offerId).toBe("plan-rules-offer");
    expect(planningNotes(view({ plan_rules_offer: false }))).toBeNull();
  });

  it("today shorter: session and dropped exercises by name", () => {
    const session = base.active_plan!.sessions[0]!;
    const ex = base.exercises[0]!;
    const n = planningNotes(
      view({
        shortened: [
          {
            session_id: session.session_id,
            dropped: [ex.exercise_id, "unbekannt"],
            steps: [1],
            fits: false,
          },
          {
            session_id: session.session_id,
            dropped: [],
            steps: [],
            fits: true,
            offer: "easy_run",
          },
        ],
      }),
    );
    expect(n?.shortened[1]?.offer?.text).toContain("lockerer Lauf");
    expect(n?.shortened[1]?.offer?.sentence).toContain("lockeren Lauf");
    expect(n?.shortened[0]).toEqual({
      sessionId: session.session_id,
      name: session.session_name,
      dropped: [ex.name, "Übung"],
      fits: false,
      offer: null,
    });
  });
});

describe("recap notes", () => {
  const recap = (extra: object) =>
    recapModel(
      view({
        recap: {
          workout_id: "w-1",
          date: "2026-11-03",
          title: "Beine",
          from_watch: false,
          exercise_count: 4,
          working_set_count: 18,
          records: [],
          week_goal: null,
          suggestion: null,
          next_session_id: null,
          ...extra,
        },
      }),
    );

  it("one hint only: week load before rest times", () => {
    const m = recap({
      week_load: load(),
      rest_hint: { exercise_id: "e-1", kind: "long_rests", message_de: "x" },
    });
    expect(m?.hint?.kind).toBe("week_load");
    expect(m?.weekLoad).toBe("130 % deiner Planwoche");
  });

  it("rest hint when the week is fine; nothing without data", () => {
    const m = recap({
      week_load: load({ finding: null }),
      rest_hint: { exercise_id: "e-1", kind: "long_rests", message_de: "x" },
    });
    expect(m?.hint?.kind).toBe("rest");
    expect(recap({})?.hint).toBeNull();
    expect(recap({})?.weekLoad).toBeNull();
  });
});

describe("review offers (W7-03c)", () => {
  const offer = (
    over: Partial<ReviewOfferView> & Pick<ReviewOfferView, "kind">,
  ): ReviewOfferView => ({
    offer_id: `2026-11-03:${over.kind}:move`,
    message_de: `Satz des Servers (${over.kind}).`,
    ...over,
  });
  const notes = (list: ReviewOfferView[]) =>
    planningNotes(view({ review_offers: list }))?.offers ?? [];

  it("shows nothing without review_offers (old server, route v1)", () => {
    expect(planningNotes(view({}))).toBeNull();
  });

  it("keeps the server's order and text, each with an id for a no", () => {
    const list = [
      offer({ kind: "plan_rebuild", weeks_since: 35 }),
      offer({ kind: "step_goal", step_target: 8000 }),
    ];
    const out = notes(list);
    expect(out.map((o) => o.offerId)).toEqual(list.map((o) => o.offer_id));
    expect(out.map((o) => o.text)).toEqual(list.map((o) => o.message_de));
    expect(out.every((o) => o.noLabel === "Nein danke")).toBe(true);
  });

  it("yes is always the chat (a swap needs a draft), never a direct write", () => {
    const first = view({}).exercises.slice(0, 2);
    const out = notes([
      offer({
        kind: "ladder_step",
        swap: {
          plan_item_id: "pi-1",
          from_exercise_id: first[0]!.exercise_id,
          to_exercise_id: first[1]!.exercise_id,
        },
      }),
      offer({ kind: "plateau", finding: "technique_hint" }),
    ]);
    for (const o of out) {
      expect(o.yes).toBeNull();
      expect(o.talk?.label).toBe("Im Chat besprechen");
    }
    expect(out[0]!.talk?.sentence).toContain(first[0]!.name);
    expect(out[0]!.talk?.sentence).toContain(first[1]!.name);
  });

  it("a note or the advice to see a doctor is only a hint", () => {
    const [check, lighter, note] = notes([
      offer({ kind: "lighter_week", signal: "note" }),
      offer({ kind: "lighter_week", signal: "check_up" }),
      offer({ kind: "lighter_week", signal: "lighter_week" }),
    ]);
    expect(note).toMatchObject({ notice: true, talk: null, tag: "Hinweis" });
    expect(check).toMatchObject({ notice: true, title: "Lass es abklären" });
    expect(lighter!.notice).toBeUndefined();
    expect(lighter!.talk).not.toBeNull();
  });

  it("names the exercise in the title, which is the card's label too", () => {
    const [a, b] = view({}).exercises;
    const [step, stuck, week, unknown] = notes([
      offer({
        kind: "ladder_step",
        exercise_id: a!.exercise_id,
        swap: {
          plan_item_id: "pi-1",
          from_exercise_id: a!.exercise_id,
          to_exercise_id: b!.exercise_id,
        },
      }),
      offer({
        kind: "plateau",
        offer_id: "p-1",
        finding: "add_set",
        exercise_id: b!.exercise_id,
      }),
      offer({ kind: "plateau", offer_id: "p-2", finding: "lighter_week" }),
      offer({ kind: "plateau", offer_id: "p-3", exercise_id: "gone" }),
    ]);
    expect(step!.title).toBe(`Nächste Stufe bei „${a!.name}“?`);
    expect(stuck!.title).toBe(`Es stockt bei „${b!.name}“`);
    expect(week!.title).toBe("Leichtere Woche?");
    expect(unknown!.title).toBe("Es stockt bei einer Übung");
  });

  it("asks „Leichtere Woche?“ only where one is offered", () => {
    const [lighter, note] = notes([
      offer({ kind: "lighter_week", offer_id: "l", signal: "lighter_week" }),
      offer({ kind: "lighter_week", offer_id: "n", signal: "note" }),
    ]);
    expect(lighter!.title).toBe("Leichtere Woche?");
    expect(note!.title).not.toContain("Leichtere Woche");
  });

  it("puts the advice to see a doctor first and a mere note last", () => {
    const out = notes([
      offer({ kind: "lighter_week", offer_id: "note", signal: "note" }),
      offer({ kind: "plan_review", offer_id: "review" }),
      offer({ kind: "lighter_week", offer_id: "check", signal: "check_up" }),
    ]);
    expect(out.map((o) => o.offerId)).toEqual(["check", "review", "note"]);
  });

  it("the advice to see a doctor shows at once, also when it comes with a reload", () => {
    const review = offer({ kind: "plan_review", offer_id: "review" });
    const other = offer({ kind: "exercise_refresh", offer_id: "other" });
    const check = offer({
      kind: "lighter_week",
      offer_id: "check",
      signal: "check_up",
    });
    const first = notes([review, other])[0]!.offerId;
    const shown = (...list: Parameters<typeof notes>[0]) =>
      offerToShow(notes(list), first)?.offerId;
    expect(shown(review, other)).toBe("review");
    expect(shown(review, other, check)).toBe("check");
    // Answered: no other offer takes the place in this visit.
    expect(shown(other)).toBeUndefined();
    expect(offerToShow(notes([check]), undefined)?.offerId).toBe("check");
  });

  it("the recap's own list is used when the overview has none", () => {
    const m = planningNotes(
      view({
        recap: {
          workout_id: "w-1",
          date: "2026-11-03",
          title: "Push",
          from_watch: false,
          exercise_count: 1,
          working_set_count: 1,
          records: [],
          week_goal: null,
          suggestion: null,
          next_session_id: null,
          review_offers: [offer({ kind: "plan_review" })],
        },
      }),
    );
    expect(m?.offers).toHaveLength(1);
  });
});
