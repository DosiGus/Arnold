/**
 * "Noch nie" in the setup and the start of someone who has not been running
 * (test report 24.12.2026): whoever says "Gar nicht" starts with run-walk,
 * whatever the break; whoever never did it is not asked for a break. All
 * values are invented.
 */
import { describe, expect, it } from "vitest";
import { standText } from "../src/views/demo/model";
import { areaQuestions, type CardProfile } from "../src/views/model/onboarding";
import { CARD_STRENGTH, stressPlan } from "./helpers/stresstest-plan";

const NEVER = { recent: "none", years: "lt1", pause: "never" } as const;

const runTypesOf = (r: any): string[] =>
  r.brief.week_plan.runs.map((x: any) => x.run_type);

describe("no run in the last three months", () => {
  for (const pause of ["none", "lt3m", "3to12m", "gt12m", "never"] as const)
    it(`a beginner starts with run-walk (break: ${pause})`, async () => {
      const r = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          trainingDays: ["mon", "thu"],
          run: true,
          runGoals: ["fitness"],
          runStand: { recent: "none", years: "lt1", pause },
          runDays: ["tue", "sat"],
          priority: "balanced",
        } as Partial<CardProfile>,
      });
      expect(r.saved.ok).toBe(true);
      expect(runTypesOf(r)).toEqual(["run_walk", "run_walk"]);
      expect(r.done.ok).toBe(true);
    });

  it("a beginner who ran a little lately keeps easy runs", async () => {
    const r = await stressPlan({
      card: {
        ...CARD_STRENGTH,
        trainingDays: ["mon", "thu"],
        run: true,
        runGoals: ["fitness"],
        runStand: { recent: "lt10", years: "lt1", pause: "none" },
        runDays: ["tue", "sat"],
        priority: "balanced",
      } as Partial<CardProfile>,
      submit: false,
    });
    expect(runTypesOf(r)).not.toContain("run_walk");
  });
});

describe("the answer „Noch nie“ on the card", () => {
  for (const area of ["strength", "run"] as const)
    it(`${area}: answers how long and leaves out the break`, () => {
      const p = {
        strength: true,
        run: true,
        strengthStand: NEVER,
        runStand: NEVER,
      } as unknown as CardProfile;
      const questions = areaQuestions(area, p);
      expect(questions.map((q) => q.id)).not.toContain("pause");
      expect(questions.find((q) => q.id === "years")!.answer).toBe("Noch nie");
    });

  it("older answers keep their break", () => {
    const old = { recent: "none", years: "lt1", pause: "gt12m" } as const;
    const p = { run: true, runStand: old } as unknown as CardProfile;
    expect(areaQuestions("run", p).find((q) => q.id === "pause")!.answer).toBe(
      "Über 1 Jahr",
    );
    expect(standText(old)).toBe("Gar nicht, Unter 1 Jahr, Pause: Über 1 Jahr");
    expect(standText(NEVER)).toBe("Noch nie");
  });

  it("plans strength for someone who never trained as for a beginner", async () => {
    const r = await stressPlan({
      card: {
        ...CARD_STRENGTH,
        strengthStand: NEVER,
      } as Partial<CardProfile>,
    });
    expect(r.saved.ok).toBe(true);
    expect(r.done.ok).toBe(true);
  });

  it("starts someone who never trained on easy steps at home", async () => {
    const offeredFor = async (strengthStand: unknown) => {
      const r = await stressPlan({
        card: {
          ...CARD_STRENGTH,
          places: ["home"],
          equipment: [],
          strengthStand,
        } as Partial<CardProfile>,
      });
      expect(r.done.ok).toBe(true);
      return r.brief.week_plan.sessions.flatMap((s: any) =>
        s.slots.flatMap((x: any) =>
          x.candidates.map((c: any) => c.exercise_id),
        ),
      ) as string[];
    };
    const never = await offeredFor(NEVER);
    expect(never).toContain("knee-push-up");
    expect(never).not.toContain("push-up");
    expect(never).not.toContain("bodyweight-single-leg-deadlift");
    // A beginner who trains already is offered the push-up.
    expect(await offeredFor({ recent: "regular", years: "lt1" })).toContain(
      "push-up",
    );
  });
});
