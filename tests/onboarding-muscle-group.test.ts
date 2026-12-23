import { describe, expect, it } from "vitest";
import { muscleGroupOf } from "../src/server/onboarding/service";

describe("the muscle group of a stored muscle name (23.12.2026)", () => {
  it("takes groups by key and by label", () => {
    expect(muscleGroupOf("arms")).toBe("arms");
    expect(muscleGroupOf("Arme")).toBe("arms");
    expect(muscleGroupOf("Rücken")).toBe("back");
  });

  it("counts a single muscle for its group: own and imported plans name those", () => {
    expect(muscleGroupOf("Bizeps")).toBe("arms");
    expect(muscleGroupOf("triceps")).toBe("arms");
    expect(muscleGroupOf("Latissimus")).toBe("back");
    expect(muscleGroupOf("Oberschenkel vorn")).toBe("legs");
    expect(muscleGroupOf(" bizeps ")).toBe("arms");
  });

  it("knows everyday names and leaves the unknown unknown", () => {
    expect(muscleGroupOf("Rumpf")).toBe("core");
    expect(muscleGroupOf("Quadrizeps")).toBe("legs");
    expect(muscleGroupOf("irgendwas")).toBeNull();
    expect(muscleGroupOf(null)).toBeNull();
  });
});
