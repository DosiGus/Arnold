/**
 * The minimum age stands in one place (`src/shared/min-age.ts`). Another
 * number must reach every text and check, ask everyone for a new confirmation,
 * and only the skill and the terms have to be edited by hand: this file says so.
 */
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { MIN_AGE_YEARS as PLANNER_MIN_AGE } from "../src/analytics/planner/constants";
import {
  HEALTH_NOTICE_ADULT_DE,
  HEALTH_NOTICE_TEXT_VERSION,
} from "../src/shared/health-notice";
import { MIN_AGE_YEARS } from "../src/shared/min-age";
import { OnboardingProfilePatchSchema } from "../src/shared/onboarding-contract";
import { createFixtureOnboarding } from "../src/server/onboarding/fixture";
import { randomUUID } from "node:crypto";

const root = resolve(import.meta.dirname, "..");
const files = (directory: string, ending: RegExp): string[] =>
  readdirSync(resolve(root, directory), { recursive: true })
    .map((file) => `${directory}/${String(file)}`)
    .filter((file) => ending.test(file));
/** "ab 18 Jahren", "unter 18", "mindestens 18 Jahre": a stated minimum age. */
const STATED = /(?:ab|unter|mindestens)\s+(\d{2})\s+Jahre/gi;
const couldBeMinimum = (age: number) => age >= 13 && age <= 18;

describe("the minimum age", () => {
  it("is one number for texts, checks and planner", () => {
    expect(PLANNER_MIN_AGE).toBe(MIN_AGE_YEARS);
    expect(HEALTH_NOTICE_ADULT_DE).toBe(
      `Ich bin mindestens ${MIN_AGE_YEARS} Jahre alt.`,
    );
  });

  it("is part of the confirmed text version, so a new number asks again", () => {
    expect(HEALTH_NOTICE_TEXT_VERSION).toMatch(
      new RegExp(`^hn-\\d+${MIN_AGE_YEARS}$`),
    );
  });

  it("is never written out in the code", () => {
    const stated = files("src", /\.tsx?$/)
      // Generated from the skills, checked below.
      .filter((file) => !file.endsWith("server/coaching-knowledge.ts"))
      .filter((file) =>
        [...readFileSync(resolve(root, file), "utf8").matchAll(STATED)].some(
          ([, age]) => couldBeMinimum(Number(age)),
        ),
      );
    expect(stated).toEqual([]);
  });

  it.each([
    "plugins/arnold/skills/arnold-trainingsplan/SKILL.md",
    "public/legal/bedingungen.html",
  ])("is the number named in %s", (file) => {
    const named = [
      ...readFileSync(resolve(root, file), "utf8").matchAll(STATED),
    ]
      .map(([, age]) => Number(age))
      .filter(couldBeMinimum);
    expect(named.length).toBeGreaterThan(0);
    expect(new Set(named)).toEqual(new Set([MIN_AGE_YEARS]));
  });

  it("refuses a younger age and accepts exactly the minimum", async () => {
    const { onboarding } = createFixtureOnboarding();
    await onboarding.startOnboarding({ request_id: randomUUID() });
    const save = (age_years: number) =>
      onboarding.updateProfile({
        request_id: randomUUID(),
        profile: OnboardingProfilePatchSchema.parse({ person: { age_years } }),
      });
    const younger = await save(MIN_AGE_YEARS - 1);
    expect(younger.error?.code).toBe("AGE_BELOW_MINIMUM");
    const allowed = await save(MIN_AGE_YEARS);
    expect(allowed.ok).toBe(true);
    expect(allowed.state!.session.profile.person.age_years).toBe(MIN_AGE_YEARS);
  });
});
