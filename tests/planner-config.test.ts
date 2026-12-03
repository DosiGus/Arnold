import { describe, expect, test } from "vitest";
import { loadPlannerConfig } from "../src/server/planner-config";

describe("loadPlannerConfig (ARNOLD_PLANNER_V2)", () => {
  test.each([
    ["missing", {}],
    ["empty", { ARNOLD_PLANNER_V2: "" }],
    ["off", { ARNOLD_PLANNER_V2: "off" }],
  ])("%s selects the old way v1", (_name, env) => {
    expect(loadPlannerConfig(env)).toEqual({ planner: "v1" });
  });

  test("on selects the new way v2", () => {
    expect(loadPlannerConfig({ ARNOLD_PLANNER_V2: "on" })).toEqual({
      planner: "v2",
    });
  });

  test.each(["ON", "yes", "1", "true", "Off", " on", "on "])(
    "the value %j stops the start with a clear message",
    (value) => {
      expect(() => loadPlannerConfig({ ARNOLD_PLANNER_V2: value })).toThrow(
        /ARNOLD_PLANNER_V2 hat den ungültigen Wert/,
      );
      expect(() => loadPlannerConfig({ ARNOLD_PLANNER_V2: value })).toThrow(
        /"off".*"on"/,
      );
    },
  );

  test("other variables do not matter and the environment is not changed", () => {
    const env = { ARNOLD_PLANNER_V2: "on", PORT: "1" };
    loadPlannerConfig(env);
    expect(env).toEqual({ ARNOLD_PLANNER_V2: "on", PORT: "1" });
  });
});
