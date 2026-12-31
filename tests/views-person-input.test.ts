/**
 * Stress test finding 5: a typed age, height or weight outside the bounds is
 * caught on the card with a German field message, and the server's English
 * schema dump never reaches the user.
 */
import { MIN_AGE_YEARS } from "../src/shared/min-age";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { readResult } from "../src/views/arnold-client";
import { personNumber } from "../src/views/model/onboarding";

describe("typed person numbers", () => {
  it("names the field and its bounds in German instead of sending", () => {
    expect(personNumber("age", "5")).toEqual({
      error: `Arnold plant erst ab ${MIN_AGE_YEARS} Jahren.`,
    });
    expect(personNumber("height", "999")).toEqual({
      error: "Größe: bitte 120 bis 230 cm in ganzen Zahlen.",
    });
    expect(personNumber("weight", "12")).toEqual({
      error: "Gewicht: bitte 30 bis 300 kg.",
    });
    expect(personNumber("age", "abc")).toEqual({
      error: `Alter: bitte ${MIN_AGE_YEARS} bis 100 Jahre in ganzen Zahlen.`,
    });
  });

  it("starts the age where the health notice does", () => {
    expect(personNumber("age", `${MIN_AGE_YEARS - 1}`)).toHaveProperty("error");
    expect(personNumber("age", `${MIN_AGE_YEARS}`)).toEqual({
      value: MIN_AGE_YEARS,
    });
  });

  it("takes a comma and clears on an empty field", () => {
    expect(personNumber("weight", "72,5")).toEqual({ value: 72.5 });
    expect(personNumber("height", " ")).toEqual({ value: undefined });
  });
});

describe("a schema refusal from the SDK", () => {
  it("is shown in German, never as the raw English dump", () => {
    expect(() =>
      readResult("update_onboarding_profile", z.unknown(), {
        isError: true,
        content: [
          {
            type: "text",
            text: "MCP error -32602: Input validation error: Invalid arguments for tool update_onboarding_profile: [ … ]",
          },
        ],
      }),
    ).toThrow(/^Eine Angabe liegt außerhalb des erlaubten Bereichs\./);
  });
});
