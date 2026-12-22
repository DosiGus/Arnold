/**
 * Stresstest helper: one setup from the card (or chat style) through the
 * onboarding service of route v2 over the full starter catalog, up to the
 * submitted proposal with the first candidate of every slot. All values are
 * invented.
 */
import { randomUUID } from "node:crypto";
import { catalogRow } from "../../src/server/account/catalog";
import { createFixtureOnboarding } from "../../src/server/onboarding/fixture";
import { planFixtureDataset } from "../../src/server/plan/fixture";
import { STARTER_EXERCISES } from "../../src/shared/exercise-starter-catalog";
import { HEALTH_NOTICE_TEXT_VERSION } from "../../src/shared/health-notice";
import { patchOf, type CardProfile } from "../../src/views/model/onboarding";

const STAMP = "2026-12-03T10:00:00Z";
const ROWS = STARTER_EXERCISES.map((e) =>
  catalogRow(e, "2026-01-01T00:00:00Z"),
);

export const emptyProfile = () => ({
  path: null,
  person: {},
  training: {
    primary_goal: null,
    experience: null,
    days_per_week: null,
    session_minutes: null,
    environment: null,
  },
  revision: 0,
  updated_at_utc: null,
});

export type StressResult = {
  saved: any;
  brief?: any;
  briefError?: any;
  done?: any;
};

/** The card's setup (`CardProfile` fields) or a chat patch of `training`. */
export async function stressPlan(input: {
  /**
   * `runPlacement` is no card answer any more (the card sends none); these
   * planner tests still hand it to the service directly.
   */
  card?: Partial<CardProfile> & {
    runPlacement?: "split" | "combine" | "extra";
  };
  training?: Record<string, unknown>;
  /** Extra `person` fields of a chat patch, e.g. `protect_areas`. */
  person?: Record<string, unknown>;
  submit?: boolean;
}): Promise<StressResult> {
  const dataset = { ...planFixtureDataset("empty"), exercises: ROWS };
  const runtime = createFixtureOnboarding({
    dataset,
    clock: () => new Date(STAMP),
  });
  const service = runtime.onboarding;
  await service.startOnboarding({ request_id: randomUUID() });
  const { runPlacement, ...card } = input.card ?? {};
  const patch: any = input.card
    ? patchOf(
        emptyProfile() as any,
        {
          path: "arnold_plan",
          healthNotice: true,
          ...card,
        } as any,
      )
    : {
        path: "arnold_plan",
        person: {
          health_notice: {
            acknowledge: true,
            text_version: HEALTH_NOTICE_TEXT_VERSION,
            adult_confirmed: true,
          },
          ...input.person,
        },
        training: input.training ?? {},
      };
  if (runPlacement)
    patch.training = { ...patch.training, run_placement: runPlacement };
  const saved: any = await service.updateProfile({
    request_id: randomUUID(),
    profile: patch,
  });
  const out: StressResult = { saved };
  if (!saved.ok) return out;
  try {
    out.brief = await service.getBrief({});
  } catch (e) {
    out.briefError = e;
    return out;
  }
  if (input.submit === false) return out;
  const picks: any[] = [];
  for (const s of out.brief.week_plan.sessions) {
    const used = new Set<string>();
    for (const slot of s.slots) {
      if (!slot.candidates.length || !slot.sets) continue;
      const c =
        slot.candidates.find((x: any) => !used.has(x.exercise_id)) ??
        slot.candidates[0];
      used.add(c.exercise_id);
      picks.push({ slot_id: slot.slot_id, exercise_id: c.exercise_id });
    }
  }
  out.done = await service.submitPlanProposal({
    request_id: randomUUID(),
    name: "Arnold-Plan",
    origin: "ai_proposal",
    sessions: [],
    picks,
  });
  return out;
}

export const CARD_STRENGTH: Partial<CardProfile> = {
  strength: true,
  run: false,
  mobility: false,
  morning: false,
  goals: ["muscle_gain"],
  strengthStand: { recent: "regular", years: "1to3" },
  trainingDays: ["mon", "wed", "fri"],
  minutes: 60,
  places: ["gym"],
} as any;
