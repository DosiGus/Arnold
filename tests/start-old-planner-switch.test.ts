/**
 * The old switch ARNOLD_PLANNER_V2 is gone. A deploy that still sets it must
 * start like any other, whatever its value.
 */
import { expect, it } from "vitest";
import { createConfiguredHttpApp } from "../src/server/bootstrap";

it.each(["on", "off", "", "nonsense"])(
  "starts with ARNOLD_PLANNER_V2=%j still in the environment",
  async (value) => {
    await expect(
      createConfiguredHttpApp({}, { ARNOLD_PLANNER_V2: value }),
    ).resolves.toBeTypeOf("function");
  },
);
