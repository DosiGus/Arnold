/**
 * Reads the switch ARNOLD_PLANNER_V2 once at start (Teil 3.5). Empty or `off`
 * selects the old way (v1), `on` the new one (v2); anything else stops the
 * start, so nobody lands in the wrong way by a typo. Pure: the caller passes
 * the environment and hands the result on as a plain field, never as a
 * module global.
 */
export type PlannerRoute = "v1" | "v2";

export interface PlannerConfig {
  planner: PlannerRoute;
}

export const PLANNER_SWITCH = "ARNOLD_PLANNER_V2";

export function loadPlannerConfig(
  env: Record<string, string | undefined>,
): PlannerConfig {
  const value = env[PLANNER_SWITCH];
  if (value === undefined || value === "" || value === "off")
    return { planner: "v1" };
  if (value === "on") return { planner: "v2" };
  throw new Error(
    `${PLANNER_SWITCH} hat den ungültigen Wert "${value}". Erlaubt sind leer, "off" (Weg v1) und "on" (Weg v2), genau in Kleinbuchstaben.`,
  );
}
