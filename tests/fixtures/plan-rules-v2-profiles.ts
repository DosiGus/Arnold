/**
 * The profiles of the W3-05 suite (ARN-WP; E5 1.3, 1.5; OR-67). Not a test
 * file. 24 profiles of the B cases (B04 and B07 are `needs_input` and
 * `conflict` by design and give no plan; B27a and B29 stand in) with the
 * rule-true filling: the plan is the planner's own template filled from the
 * first candidate of every slot, checked against the rules of W3-02 to W3-04
 * with `evaluatePlan`. Besides, the corpus of the mutation test: the 24
 * profiles, random profiles of the six streams with fixed seeds, and
 * beginner variants of them.
 */
import type {
  PlannerProfile,
  PlannerState,
} from "../../src/analytics/planner/types";
import { PlannerInputError } from "../../src/analytics/planner/template";
import { standardStateFor } from "../../src/analytics/planner/week";
import { mulberry32 } from "../analytics-running-week-helpers";
import {
  B_CASES,
  MON,
  RUN_BEGINNER,
  SEED,
  plan,
  randomProfile,
  randomState,
  type Stream,
} from "../analytics-week-planner-fixtures";
import { caseOf, type PlanCase } from "../analytics-plan-rules-fixtures";

/** The 24 profiles of the suite (ids of `B_CASES`). */
export const V2_PROFILE_IDS: readonly string[] = [
  "B01",
  "B02",
  "B03",
  "B05",
  "B06",
  "B08",
  "B09a",
  "B09b",
  "B10",
  "B11",
  "B12",
  "B13",
  "B14",
  "B15",
  "B17",
  "B18",
  "B19",
  "B21",
  "B22",
  "B23",
  "B25",
  "B26",
  "B27a",
  "B29",
];

export interface V2Profile {
  id: string;
  profile: PlannerProfile;
}

export const V2_PROFILES: readonly V2Profile[] = V2_PROFILE_IDS.map((id) => {
  const found = B_CASES.find((c) => c.id === id);
  if (found === undefined) throw new Error(`no B case ${id}`);
  return { id, profile: found.profile };
});

/** The plan case of a profile, or null when the planner gives no plan. */
export function tryCase(
  id: string,
  profile: PlannerProfile,
  state: PlannerState | null = null,
  mode: "onboarding" | "rebuild" = "onboarding",
): PlanCase | null {
  try {
    const template = plan(profile, mode);
    if (template.status !== "ok") return null;
    return caseOf(id, profile, state, mode, template);
  } catch (e) {
    if (e instanceof PlannerInputError) return null;
    throw e;
  }
}

/** The 24 filled plans (all of them give a plan). */
export function v2Cases(): PlanCase[] {
  return V2_PROFILES.map(({ id, profile }) => {
    const c = tryCase(id, profile);
    if (c === null) throw new Error(`profile ${id} gives no plan`);
    return c;
  });
}

/** Seeds of the streams, as in the planner's property suite. */
export const STREAM_BASE: Record<string, number> = {
  free: 0,
  a: 1_000_000,
  b: 2_000_000,
  c: 3_000_000,
  d: 4_000_000,
  f: 6_000_000,
};

export const seedOf = (stream: Stream, i: number): number =>
  SEED + STREAM_BASE[stream]! + i * 7919;

/** Random profile `i` of a stream with its fixed seed. */
export const randomProfileOf = (stream: Stream, i: number): PlannerProfile =>
  randomProfile(mulberry32(seedOf(stream, i)), { stream, index: i });

/** A beginner version of a profile (strength and run level). */
export function beginnerOf(profile: PlannerProfile): PlannerProfile {
  return {
    ...profile,
    strength_level: profile.modules.strength ? "beginner" : null,
    run:
      profile.run === null
        ? null
        : {
            ...profile.run,
            ...RUN_BEGINNER,
            runs_per_week: profile.run.runs_per_week,
          },
  };
}

/** Mode of case `i`: every third case is an onboarding, the rest rebuilds. */
export const modeOf = (i: number): "onboarding" | "rebuild" =>
  i % 3 === 0 ? "onboarding" : "rebuild";

const CORPUS_STREAMS: Stream[] = ["free", "a", "b", "c", "d", "f"];

/**
 * Corpus of the mutation test: the 24 profiles, then `random` profiles of the
 * free stream and `random / 3` of each of the five other streams (a to f),
 * every fourth with a random state of the planner's generator, and a
 * beginner version of every second random profile of the free stream.
 */
export function mutationCorpus(random: number): PlanCase[] {
  const out: PlanCase[] = [...v2Cases()];
  for (const stream of CORPUS_STREAMS) {
    const n = stream === "free" ? random : Math.ceil(random / 3);
    for (let i = 0; i < n; i++) {
      const profile = randomProfileOf(stream, i);
      const base = tryCase(`${stream}-${i}`, profile, null, modeOf(i));
      if (base !== null)
        out.push(
          i % 4 === 3 ? { ...base, state: randomStateOf(base, i) } : base,
        );
      if (stream === "free" && i % 2 === 0) {
        const beginner = tryCase(
          `${stream}-${i}-beginner`,
          beginnerOf(profile),
        );
        if (beginner !== null) out.push(beginner);
      }
    }
  }
  return out;
}

/** The standard state of a case (the week of `MON`). */
export const standardOf = (c: PlanCase): PlannerState =>
  standardStateFor(c.scaffold.template, MON);

/** A random state of the planner's generator for a case. */
export const randomStateOf = (c: PlanCase, i: number): PlannerState =>
  randomState(
    mulberry32(seedOf("free", i) + 17),
    c.scaffold.template,
    c.profile,
  );
